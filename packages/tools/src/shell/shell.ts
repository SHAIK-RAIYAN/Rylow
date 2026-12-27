import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { classifyCommand, getShellInfo, runProcess, type SandboxProvider } from "@rylow/sandbox";
import { z } from "zod";

/** Human name of the shell that string commands really run in on this host. */
function shellLabel(): string {
  const { name } = getShellInfo();
  if (name === "pwsh") return "PowerShell 7 (pwsh)";
  if (name === "powershell") return "Windows PowerShell 5.1";
  return name;
}
const SHELL_LABEL = shellLabel();

export const shellInputSchema = z.object({
  command: z
    .union([z.string(), z.array(z.string()).min(1)])
    .describe(
      `Command to run in ${SHELL_LABEL}, as one string; or an argv array to run a program directly without a shell. Non-interactive; stdin is closed.`,
    ),
  cwd: z
    .string()
    .optional()
    .describe("Workspace-relative working directory (default: workspace root)."),
  timeoutMs: z
    .number()
    .int()
    .min(1000)
    .max(1_800_000)
    .optional()
    .describe("Timeout in milliseconds (default 120000, max 1800000)."),
  description: z
    .string()
    .max(200)
    .describe("REQUIRED. 5-10 word summary of what this command does, shown to the user."),
  env: z
    .record(z.string(), z.string())
    .optional()
    .describe("Extra environment variables for this command."),
});
export type ShellInput = z.infer<typeof shellInputSchema>;

export const shellOutputSchema = z.object({
  exitCode: z.number().nullable(),
  signal: z.string().nullable(),
  timedOut: z.boolean(),
  stdout: z.string(),
  stderr: z.string(),
  truncated: z.boolean(),
  artifactId: z.string().optional(),
  durationMs: z.number(),
  sandboxed: z.boolean(),
  hint: z.string().optional(),
});
export type ShellOutput = z.infer<typeof shellOutputSchema>;

export const shellContract: ToolContract<ShellInput, ShellOutput> = defineToolContract({
  name: "shell",
  description: `Runs a command in ${SHELL_LABEL} inside the workspace. Output capped at 30 KB. Times out after 120s unless timeoutMs is set. Always pass a short description.`,
  inputSchema: shellInputSchema,
  outputSchema: shellOutputSchema,
  risk: "R2", // Base risk; dynamically elevated to R3 by riskOf()
  concurrencySafe: false,
  riskOf: (input: ShellInput, ctx) => {
    const analysis = classifyCommand(input.command, { workspaceRoot: ctx?.workspaceRoot });
    return analysis.risk;
  },
});

export interface ExecuteShellOptions {
  sandboxed?: boolean | undefined;
  sandboxProvider?: SandboxProvider | undefined;
  /** Refuse to run when the sandbox cannot start (sandbox.enabled="on"). */
  requireSandbox?: boolean | undefined;
  sandboxNetwork?: "off" | "allowlist" | "on" | undefined;
  envPassthrough?: string[] | undefined;
  /** Cap on captured stdout/stderr bytes (settings.shell.maxOutputBytes). */
  maxOutputBytes?: number | undefined;
  signal?: AbortSignal | undefined;
  /** Live output callback (decoded, redacted chunks), e.g. for a streaming tool card. */
  onOutput?: ((stream: "stdout" | "stderr", text: string) => void) | undefined;
}

export async function executeShell(
  input: ShellInput,
  workspaceRoot: string,
  options?: ExecuteShellOptions,
): Promise<ToolExecutionResult<ShellOutput>> {
  const runRes = await runProcess({
    command: input.command,
    cwd: input.cwd,
    workspaceRoot,
    timeoutMs: input.timeoutMs,
    env: input.env,
    envPassthrough: options?.envPassthrough,
    maxOutputBytes: options?.maxOutputBytes,
    sandboxed: options?.sandboxed ?? false,
    sandboxProvider: options?.sandboxProvider,
    requireSandbox: options?.requireSandbox,
    sandboxNetwork: options?.sandboxNetwork,
    signal: options?.signal,
    onOutput: options?.onOutput,
  });

  if (runRes.timedOut) {
    // A timeout is a result, not a tool failure: hand the model the partial output so it
    // can see how far the command got.
    const timeoutMessage = (runRes.error ?? "Command timed out").replace(
      /^COMMAND_TIMEOUT:\s*/,
      "",
    );
    return {
      ok: true,
      data: {
        exitCode: null,
        signal: runRes.signal,
        timedOut: true,
        stdout: runRes.stdout,
        stderr: runRes.stderr,
        truncated: runRes.truncated,
        durationMs: runRes.durationMs,
        sandboxed: runRes.sandboxed,
        hint: runRes.hint ? `${timeoutMessage}. ${runRes.hint}` : timeoutMessage,
      },
    };
  }

  if (!runRes.ok) {
    return {
      ok: false,
      error: runRes.error || runRes.stderr || "Process execution failed",
      code: runRes.code || "PROCESS_FAILED",
    };
  }

  return {
    ok: true,
    data: {
      exitCode: runRes.exitCode,
      signal: runRes.signal,
      timedOut: runRes.timedOut,
      stdout: runRes.stdout,
      stderr: runRes.stderr,
      truncated: runRes.truncated,
      durationMs: runRes.durationMs,
      sandboxed: runRes.sandboxed,
      hint: runRes.hint,
    },
  };
}
