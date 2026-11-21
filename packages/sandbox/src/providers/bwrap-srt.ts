import process from "node:process";
import type {
  SandboxPolicy,
  SandboxProbeResult,
  SandboxProvider,
  WrappedCommand,
} from "../types.js";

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

  async probe(): Promise<SandboxProbeResult> {
    const isLinux = process.platform === "linux";
    if (!isLinux) {
      return {
        available: false,
        reason: "Bubblewrap is only available on Linux",
      };
    }
    return {
      available: true,
      version: "Linux Bubblewrap (bwrap)",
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
