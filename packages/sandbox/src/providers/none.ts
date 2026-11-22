import process from "node:process";
import type {
  SandboxPolicy,
  SandboxProbeResult,
  SandboxProvider,
  WrappedCommand,
} from "../types.js";

/**
 * NoneSandboxProvider: Passthrough provider when sandbox is off or on Windows
 */
export class NoneSandboxProvider implements SandboxProvider {
  readonly kind = "none";
  private platform: NodeJS.Platform;

  constructor(options?: { platform?: NodeJS.Platform }) {
    this.platform = options?.platform ?? process.platform;
  }

  async probe(): Promise<SandboxProbeResult> {
    const isWindows = this.platform === "win32";
    return {
      available: false,
      reason: isWindows
        ? "No OS sandbox active on Windows (approval-gated passthrough)"
        : "No sandbox active (passthrough with approvals)",
      fixHint: isWindows
        ? "Windows does not run an OS sandbox by default. Commands are approval-gated (R1-R3 prompt for user approval). For kernel sandboxing on Windows, run Rylow inside WSL2 with bubblewrap or use opt-in container mode."
        : "Enable an OS sandbox (Seatbelt on macOS, bubblewrap on Linux) or use container mode.",
    };
  }

  async wrap(
    cmd: { file: string; argv: string[]; cwd: string },
    policy: SandboxPolicy,
  ): Promise<WrappedCommand> {
    return {
      file: cmd.file,
      argv: [...cmd.argv],
      env: { ...policy.env },
      cleanup: async () => {},
    };
  }

  async dispose(): Promise<void> {}
}
