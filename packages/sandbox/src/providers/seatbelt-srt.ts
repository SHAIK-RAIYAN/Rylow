import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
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

export type SeatbeltProbeExecResult = {
  code: number | null;
  error?: string | undefined;
  stdout?: string | undefined;
  stderr?: string | undefined;
};

export type SeatbeltProbeExec = (file: string, args: string[]) => Promise<SeatbeltProbeExecResult>;

export async function defaultSeatbeltProbeExec(
  file: string,
  args: string[],
): Promise<SeatbeltProbeExecResult> {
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
 * Resolves symlinks in the longest existing prefix of a path (macOS /tmp is /private/tmp, and
 * Seatbelt matches real paths). Paths that do not exist yet keep their literal tail.
 */
export function realPathLoose(p: string): string {
  if (process.platform === "win32") return p;
  let current = p;
  const tail: string[] = [];
  for (let i = 0; i < 64; i++) {
    try {
      const real = realpathSync.native(current);
      return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return p;
      tail.push(path.basename(current));
      current = parent;
    }
  }
  return p;
}

/** Escapes a path for use inside a double-quoted Seatbelt string. */
function sbString(p: string): string {
  return realPathLoose(p).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * Generates an Apple Seatbelt Tiny Profile string for macOS sandboxing
 */
export function generateSeatbeltProfile(policy: SandboxPolicy): string {
  const lines: string[] = [
    "(version 1)",
    "(deny default)",
    "(allow process-exec)",
    "(allow process-fork)",
    "(allow sysctl-read)",
    // Needed by almost every real program (dyld, libc, ttys); without them even `echo` fails.
    "(allow mach-lookup)",
    "(allow signal (target self))",
    "(allow ipc-posix-shm)",
    "(allow file-ioctl)",
    '(allow file-write* (literal "/dev/null") (regex #"^/dev/tty"))',
  ];

  // Allow reads
  for (const root of policy.readRoots) {
    lines.push(`(allow file-read* (subpath "${sbString(root)}"))`);
  }

  // Deny sensitive reads (secrets)
  for (const deny of policy.denyRead) {
    lines.push(`(deny file-read* (subpath "${sbString(deny)}"))`);
  }

  // Allow writes
  if (policy.mode === "workspace-write") {
    for (const root of policy.writeRoots) {
      lines.push(`(allow file-write* (subpath "${sbString(root)}"))`);
    }
  }

  // Deny protected writes
  for (const deny of policy.denyWrite) {
    lines.push(`(deny file-write* (subpath "${sbString(deny)}"))`);
  }

  // Network policy
  if (policy.network.mode === "off") {
    lines.push("(deny network*)");
  } else if (policy.network.mode === "allowlist") {
    // Only allow loopback proxy port connection in allowlist mode
    lines.push('(allow network* (local ip "localhost:*"))');
  } else {
    lines.push("(allow network*)");
  }

  return lines.join("\n");
}

/**
 * SeatbeltSandboxProvider: macOS sandboxing provider using sandbox-exec / srt
 */
export class SeatbeltSandboxProvider implements SandboxProvider {
  readonly kind = "seatbelt";
  private execFn: SeatbeltProbeExec;
  private platform: NodeJS.Platform;

  constructor(options?: { execFn?: SeatbeltProbeExec; platform?: NodeJS.Platform }) {
    this.execFn = options?.execFn ?? defaultSeatbeltProbeExec;
    this.platform = options?.platform ?? process.platform;
  }

  async probe(): Promise<SandboxProbeResult> {
    if (this.platform !== "darwin") {
      return {
        available: false,
        reason: "Seatbelt is only available on macOS (darwin)",
      };
    }

    const check = await this.execFn("sandbox-exec", [
      "-p",
      "(version 1)(allow default)",
      "/usr/bin/true",
    ]);
    if (check.code !== 0) {
      return {
        available: false,
        reason: "sandbox-exec binary failed or not available",
        fixHint: "sandbox-exec is built into macOS 13+",
      };
    }

    return {
      available: true,
      version: "macOS Seatbelt (sandbox-exec)",
    };
  }

  async wrap(
    cmd: { file: string; argv: string[]; cwd: string },
    policy: SandboxPolicy,
  ): Promise<WrappedCommand> {
    const profile = generateSeatbeltProfile(policy);

    return {
      file: "sandbox-exec",
      argv: ["-p", profile, cmd.file, ...cmd.argv],
      env: { ...policy.env },
      cleanup: async () => {},
    };
  }

  async dispose(): Promise<void> {}
}
