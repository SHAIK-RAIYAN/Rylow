import { execFile } from "node:child_process";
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

/**
 * Builds bubblewrap (bwrap) CLI arguments from SandboxPolicy
 */
export function buildBwrapArgs(
  cmd: { file: string; argv: string[]; cwd: string },
  policy: SandboxPolicy,
): string[] {
  const args: string[] = ["--die-with-parent", "--dev", "/dev", "--proc", "/proc"];

  // Read-only binds
  for (const root of policy.readRoots) {
    args.push("--ro-bind", root, root);
  }

  // Writable binds
  if (policy.mode === "workspace-write") {
    for (const root of policy.writeRoots) {
      args.push("--bind", root, root);
    }
  }

  // Mask sensitive paths / denyRead
  for (const deny of policy.denyRead) {
    args.push("--tmpfs", deny);
  }

  // Network isolation
  if (policy.network.mode === "off") {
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
