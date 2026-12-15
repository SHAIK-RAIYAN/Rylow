import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import type {
  SandboxPolicy,
  SandboxProbeResult,
  SandboxProvider,
  WrappedCommand,
} from "../types.js";

const execFileAsync = promisify(execFile);

export type BwrapProbeExecResult = {
  code: number | null;
  error?: string | undefined;
  stdout?: string | undefined;
  stderr?: string | undefined;
};

export type BwrapProbeExec = (file: string, args: string[]) => Promise<BwrapProbeExecResult>;

export async function defaultBwrapProbeExec(
  file: string,
  args: string[],
): Promise<BwrapProbeExecResult> {
  try {
    const res = await execFileAsync(file, args, { timeout: 2000 });
    return { code: 0, stdout: res.stdout, stderr: res.stderr };
  } catch (err: unknown) {
    const error = err as {
      code?: number | string;
      message?: string;
      stdout?: string;
      stderr?: string;
    };
    return {
      code: typeof error.code === "number" ? error.code : 1,
      error: error.message,
      stdout: error.stdout,
      stderr: error.stderr,
    };
  }
}

/** Expands leading `~` or `~/` against the current home directory. */
function resolveHomeAlias(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

/** "dir" | "file" | undefined (missing). bwrap cannot create mountpoints under a read-only root. */
function kindOf(p: string): "dir" | "file" | undefined {
  try {
    return statSync(p).isDirectory() ? "dir" : "file";
  } catch {
    return undefined;
  }
}

/**
 * Builds bubblewrap (bwrap) CLI arguments from SandboxPolicy.
 *
 * Order matters: bwrap applies mounts left to right, so the read-only root comes first and
 * everything layered over it (/dev, /proc, /tmp, writable binds, masks) comes after.
 */
export function buildBwrapArgs(
  cmd: { file: string; argv: string[]; cwd: string },
  policy: SandboxPolicy,
  /** Test seam: how to classify a host path (default: stat). */
  pathKind: (p: string) => "dir" | "file" | undefined = kindOf,
): string[] {
  const args: string[] = ["--die-with-parent"];

  // 1. Read-only binds (normally "/" )
  for (const root of policy.readRoots) {
    const resolved = resolveHomeAlias(root);
    args.push("--ro-bind", resolved, resolved);
  }

  // 2. Fresh /dev, /proc and /tmp over the read-only root
  args.push("--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp");

  // 3. Writable binds (the workspace and the real temp dir)
  if (policy.mode === "workspace-write") {
    for (const root of policy.writeRoots) {
      const resolved = resolveHomeAlias(root);
      args.push("--bind", resolved, resolved);
    }
  }

  // 4. Protected paths stay read-only even inside a writable root (e.g. .git, .rylow)
  if (policy.mode === "workspace-write") {
    for (const deny of policy.denyWrite) {
      const resolved = resolveHomeAlias(deny);
      if (pathKind(resolved) !== undefined) args.push("--ro-bind", resolved, resolved);
    }
  }

  // 5. Mask sensitive paths: directories become empty tmpfs, files are replaced by /dev/null.
  //    Missing paths are skipped (nothing to hide, and bwrap cannot mount on them).
  for (const deny of policy.denyRead) {
    const resolved = resolveHomeAlias(deny);
    const kind = pathKind(resolved);
    if (kind === "dir") args.push("--tmpfs", resolved);
    else if (kind === "file") args.push("--ro-bind", "/dev/null", resolved);
  }

  // 6. Network isolation. "allowlist" is not enforceable without a proxy, so callers decide
  //    the effective mode (see resolveSandbox); only "on" keeps the host network.
  if (policy.network.mode !== "on") {
    args.push("--unshare-net");
  }

  // Set working directory
  args.push("--chdir", cmd.cwd);

  // Command delimiter
  args.push("--", cmd.file, ...cmd.argv);

  return args;
}

/**
 * BwrapSandboxProvider: Linux sandboxing provider using bubblewrap / srt
 */
export class BwrapSandboxProvider implements SandboxProvider {
  readonly kind = "bwrap";
  private execFn: BwrapProbeExec;
  private platform: NodeJS.Platform;

  constructor(options?: { execFn?: BwrapProbeExec; platform?: NodeJS.Platform }) {
    this.execFn = options?.execFn ?? defaultBwrapProbeExec;
    this.platform = options?.platform ?? process.platform;
  }

  async probe(): Promise<SandboxProbeResult> {
    if (this.platform !== "linux") {
      return {
        available: false,
        reason: "Bubblewrap is only available on Linux",
      };
    }

    // 1. Check if bwrap exists
    const versionCheck = await this.execFn("bwrap", ["--version"]);
    if (versionCheck.code !== 0 || versionCheck.error?.includes("ENOENT")) {
      return {
        available: false,
        reason: "bubblewrap binary ('bwrap') not found on PATH",
        fixHint:
          "Install bubblewrap: sudo apt install bubblewrap socat ripgrep (Debian/Ubuntu) or sudo dnf install bubblewrap socat ripgrep (Fedora)",
      };
    }

    // 2. Check unprivileged user namespaces via bwrap --ro-bind / / true
    const usernsCheck = await this.execFn("bwrap", ["--ro-bind", "/", "/", "true"]);
    if (usernsCheck.code !== 0) {
      return {
        available: false,
        reason: "Unprivileged user namespaces are disabled or restricted by kernel/AppArmor",
        fixHint:
          "Enable unprivileged user namespaces: sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0 (Ubuntu 24.04+) or configure AppArmor profile for bwrap",
      };
    }

    return {
      available: true,
      version: versionCheck.stdout?.trim() || "Linux Bubblewrap (bwrap)",
    };
  }

  async wrap(
    cmd: { file: string; argv: string[]; cwd: string },
    policy: SandboxPolicy,
  ): Promise<WrappedCommand> {
    const bwrapArgs = buildBwrapArgs(cmd, policy);

    return {
      file: "bwrap",
      argv: bwrapArgs,
      env: { ...policy.env },
      cleanup: async () => {},
    };
  }

  async dispose(): Promise<void> {}
}
