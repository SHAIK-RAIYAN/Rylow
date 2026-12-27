import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import type { CredentialEntry, CredentialsFile } from "./types.js";

const execFileAsync = promisify(execFile);

/** Runs a program and resolves its stdout (injectable for tests). */
export type ExecFileFn = (file: string, args: string[]) => Promise<string>;
const defaultExec: ExecFileFn = async (file, args) =>
  String((await execFileAsync(file, args, { windowsHide: true })).stdout);

export class InsecureCredentialsFileError extends Error {
  constructor(
    public readonly filePath: string,
    public readonly mode: number,
  ) {
    super(
      `Insecure permissions on credentials file: '${filePath}' (mode: 0${(mode & 0o777).toString(8)}). File must not be accessible by group or others. Fix with: chmod 600 "${filePath}"`,
    );
    this.name = "InsecureCredentialsFileError";
  }
}

export function getRylowHome(env: NodeJS.ProcessEnv = process.env): string {
  if (env.RYLOW_HOME) {
    return path.resolve(env.RYLOW_HOME);
  }
  return path.join(os.homedir(), ".rylow");
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.promises.rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 4 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw err;
      await new Promise((r) => setTimeout(r, 40 * (attempt + 1)));
    }
  }
}

export class CredentialsFileStore {
  private readonly filePath: string;
  private readonly dirPath: string;
  private readonly onWarning: ((msg: string) => void) | undefined;
  private readonly exec: ExecFileFn;
  private readonly platform: NodeJS.Platform;
  private aclChecked = false;

  constructor(
    customPath?: string,
    options?: {
      onWarning?: ((msg: string) => void) | undefined;
      execFile?: ExecFileFn | undefined;
      /** Platform to behave as (tests); defaults to the real one. */
      platform?: NodeJS.Platform | undefined;
    },
  ) {
    this.platform = options?.platform ?? process.platform;
    this.onWarning = options?.onWarning;
    this.exec = options?.execFile ?? defaultExec;
    if (customPath) {
      this.filePath = path.resolve(customPath);
      this.dirPath = path.dirname(this.filePath);
    } else {
      this.dirPath = getRylowHome();
      this.filePath = path.join(this.dirPath, "credentials.json");
    }
  }

  getFilePath(): string {
    return this.filePath;
  }

  getDirPath(): string {
    return this.dirPath;
  }

  /**
   * Reads credentials file, verifying strict permissions on POSIX systems.
   */
  async read(): Promise<CredentialsFile> {
    if (!fs.existsSync(this.filePath)) {
      return { v: 1, entries: {} };
    }

    // Check permissions: mode bits on POSIX, the ACL (once per process) on Windows
    if (this.platform === "win32") {
      await this.ensureWindowsAcl();
    } else {
      const stat = await fs.promises.stat(this.filePath);
      if ((stat.mode & 0o077) !== 0) {
        throw new InsecureCredentialsFileError(this.filePath, stat.mode);
      }
    }

    try {
      // A UTF-8 BOM (Notepad adds one) must not make the file look corrupt.
      const content = (await fs.promises.readFile(this.filePath, "utf8")).replace(/^\uFEFF/, "");
      const parsed = JSON.parse(content) as CredentialsFile;
      if (parsed && parsed.v === 1 && typeof parsed.entries === "object") {
        return parsed;
      }
      return { v: 1, entries: {} };
    } catch (err: unknown) {
      if (err instanceof InsecureCredentialsFileError) throw err;
      return { v: 1, entries: {} };
    }
  }

  /**
   * Writes credentials file atomically: write to temp file, fsync, rename,
   * setting 0600 permissions on POSIX and executing icacls on Windows.
   */
  async write(data: CredentialsFile): Promise<void> {
    await fs.promises.mkdir(this.dirPath, { recursive: true, mode: 0o700 });

    const tmpPath = path.join(
      this.dirPath,
      `.credentials.json.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`,
    );

    const json = JSON.stringify(data, null, 2);

    // An existing file that does not parse is kept as a backup, never silently overwritten:
    // the new content only has the entries we managed to read.
    await this.backupIfCorrupt();

    try {
      // Write temp file with restricted mode
      const fd = await fs.promises.open(tmpPath, "w", 0o600);
      try {
        await fd.writeFile(json, "utf8");
        await fd.sync();
      } finally {
        await fd.close();
      }

      // Atomically rename over destination (Windows may briefly lock it: retry)
      await renameWithRetry(tmpPath, this.filePath);
    } catch (err) {
      // Never leave a plaintext copy of the keys behind.
      await fs.promises.unlink(tmpPath).catch(() => undefined);
      throw err;
    }

    // Apply strict permissions
    if (this.platform !== "win32") {
      await fs.promises.chmod(this.filePath, 0o600);
    } else {
      await this.restrictWindowsAcl(this.filePath);
    }
  }

  private async backupIfCorrupt(): Promise<void> {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const raw = (await fs.promises.readFile(this.filePath, "utf8")).replace(/^\uFEFF/, "");
      JSON.parse(raw);
    } catch {
      const backup = `${this.filePath}.corrupt-${Date.now()}`;
      try {
        await fs.promises.copyFile(this.filePath, backup);
        await fs.promises.chmod(backup, 0o600).catch(() => undefined);
        this.onWarning?.(`credentials file could not be read; the old file was kept as ${backup}`);
      } catch {
        // Backup is best effort.
      }
    }
  }

  /**
   * Restricts the file to the current user: icacls /inheritance:r /grant:r "*<SID>:(F)".
   * The grant is by SID (`whoami /user`): an account name read from console output breaks
   * on non-ASCII names and on Microsoft and Azure AD accounts. Without a SID the account
   * name from `whoami` is the fallback. Failures are reported as a warning, never ignored:
   * the key would otherwise sit in a file other local users may be able to read.
   */
  private async restrictWindowsAcl(targetPath: string): Promise<void> {
    let grantee: string | undefined;
    try {
      const out = await this.exec("whoami", ["/user", "/fo", "csv", "/nh"]);
      const sid = /"(S-1-[0-9-]+)"/.exec(out)?.[1];
      if (sid) grantee = `*${sid}`;
    } catch {
      // Fall through to the account name.
    }
    if (!grantee) {
      try {
        grantee = (await this.exec("whoami", [])).trim() || undefined;
      } catch {
        grantee = undefined;
      }
      grantee ??= process.env.USERNAME;
    }
    if (!grantee) {
      this.onWarning?.(
        `Could not determine the current Windows user; permissions on ${targetPath} were not restricted.`,
      );
      return;
    }
    try {
      await this.exec("icacls.exe", [targetPath, "/inheritance:r", "/grant:r", `${grantee}:(F)`]);
    } catch (err) {
      this.onWarning?.(
        `Could not restrict permissions on ${targetPath} (icacls failed: ${(err as Error).message}). Other users on this machine may be able to read it.`,
      );
    }
  }

  /**
   * Once per process: a credentials file that inherits permissions (copied in, or its
   * restriction failed earlier) or names Everyone / Users is tightened to the current user.
   */
  private async ensureWindowsAcl(): Promise<void> {
    if (this.aclChecked) return;
    this.aclChecked = true;
    try {
      const out = await this.exec("icacls.exe", [this.filePath]);
      if (/\(I\)|Everyone:|BUILTIN\\Users:|Authenticated Users:/i.test(out)) {
        this.onWarning?.(
          `The credentials file ${this.filePath} was readable by other users; restricting it to you.`,
        );
        await this.restrictWindowsAcl(this.filePath);
      }
    } catch {
      // icacls missing or failing: the write path warns when it matters.
    }
  }

  async getEntry(account: string): Promise<CredentialEntry | null> {
    const data = await this.read();
    return data.entries[account] ?? null;
  }

  async setEntry(account: string, entry: CredentialEntry): Promise<void> {
    const data = await this.read();
    data.entries[account] = entry;
    await this.write(data);
  }

  async deleteEntry(account: string): Promise<boolean> {
    const data = await this.read();
    if (data.entries[account]) {
      delete data.entries[account];
      await this.write(data);
      return true;
    }
    return false;
  }

  async clear(): Promise<void> {
    if (fs.existsSync(this.filePath)) {
      try {
        await fs.promises.unlink(this.filePath);
      } catch (err: unknown) {
        if (this.platform === "win32") {
          try {
            await fs.promises.chmod(this.filePath, 0o666);
            await fs.promises.unlink(this.filePath);
          } catch {
            // ignore
          }
        } else {
          throw err;
        }
      }
    }
  }
}
