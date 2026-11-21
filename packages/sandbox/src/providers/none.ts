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

  async probe(): Promise<SandboxProbeResult> {
    return {
      available: true,
      reason: "No sandbox active (passthrough with approvals)",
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
