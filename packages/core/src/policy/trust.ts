import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

export interface TrustRecord {
  trustedAt?: string | undefined;
  settingsHash?: string | undefined;
  /** Set when the user answered "do not trust"; the folder is not asked about again. */
  declinedAt?: string | undefined;
}

export interface WorkspaceTrustStoreOptions {
  trustFilePath?: string | undefined;
}

/**
 * Checks if a path is a root directory or the user's home directory.
 */
export function isRestrictedRoot(resolvedPath: string): boolean {
  const norm = path.normalize(resolvedPath).toLowerCase();
  const root = path.parse(norm).root.toLowerCase();

  // Root directory like / or C:\
  if (norm === root || norm === `${root}\\` || norm === `${root}/`) {
    return true;
  }

  // User home directory
  const home = os.homedir().toLowerCase();
  if (norm === home) {
    return true;
  }

  return false;
}

export class WorkspaceTrustStore {
  readonly trustFilePath: string;
  private records: Record<string, TrustRecord> = {};
  private loaded = false;

  constructor(options?: WorkspaceTrustStoreOptions) {
    if (options?.trustFilePath) {
      this.trustFilePath = options.trustFilePath;
    } else {
      const rylowHome =
        process.env.RYLOW_HOME ||
        path.join(process.env.USERPROFILE || process.env.HOME || ".", ".rylow");
      this.trustFilePath = path.join(rylowHome, "trust.json");
    }
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    if (existsSync(this.trustFilePath)) {
      try {
        const raw = await fs.readFile(this.trustFilePath, "utf8");
        this.records = JSON.parse(raw);
      } catch {
        this.records = {};
      }
    } else {
      this.records = {};
    }
    this.loaded = true;
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.trustFilePath), { recursive: true });
    await fs.writeFile(this.trustFilePath, JSON.stringify(this.records, null, 2), "utf8");
  }

  isTrusted(projectRoot: string): boolean {
    const record = this.records[path.resolve(projectRoot)];
    return Boolean(record?.trustedAt) && !record?.declinedAt;
  }

  /** True once the user has answered the trust question for this folder (yes or no). */
  hasDecision(projectRoot: string): boolean {
    return this.records[path.resolve(projectRoot)] !== undefined;
  }

  /** Records that the user chose not to trust this folder. */
  async decline(projectRoot: string): Promise<void> {
    await this.load();
    this.records[path.resolve(projectRoot)] = { declinedAt: new Date().toISOString() };
    await this.save();
  }

  async trust(projectRoot: string, settingsHash?: string): Promise<void> {
    await this.load();
    const resolved = path.resolve(projectRoot);

    if (isRestrictedRoot(resolved)) {
      throw new Error(
        `Cannot trust filesystem root or home directory as a workspace: '${resolved}'`,
      );
    }

    this.records[resolved] = {
      trustedAt: new Date().toISOString(),
      settingsHash,
    };
    await this.save();
  }

  async untrust(projectRoot: string): Promise<void> {
    await this.load();
    const resolved = path.resolve(projectRoot);
    delete this.records[resolved];
    await this.save();
  }

  list(): Record<string, TrustRecord> {
    return { ...this.records };
  }
}
