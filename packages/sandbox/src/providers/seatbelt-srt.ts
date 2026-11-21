import process from "node:process";
import type {
  SandboxPolicy,
  SandboxProbeResult,
  SandboxProvider,
  WrappedCommand,
} from "../types.js";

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
  ];

  // Allow reads
  for (const root of policy.readRoots) {
    lines.push(`(allow file-read* (subpath "${root}"))`);
  }

  // Deny sensitive reads (secrets)
  for (const deny of policy.denyRead) {
    lines.push(`(deny file-read* (subpath "${deny}"))`);
  }

  // Allow writes
  if (policy.mode === "workspace-write") {
    for (const root of policy.writeRoots) {
      lines.push(`(allow file-write* (subpath "${root}"))`);
    }
  }

  // Deny protected writes
  for (const deny of policy.denyWrite) {
    lines.push(`(deny file-write* (subpath "${deny}"))`);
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

  async probe(): Promise<SandboxProbeResult> {
    const isDarwin = process.platform === "darwin";
    if (!isDarwin) {
      return {
        available: false,
        reason: "Seatbelt is only available on macOS (darwin)",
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
