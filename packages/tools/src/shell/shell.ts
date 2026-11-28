import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { classifyCommand, getShellInfo, runProcess } from "@rylow/sandbox";
import { z } from "zod";

function formatShellDisplayName(): string {
  const info = getShellInfo();
  if (process.platform === "win32") {
    return info.name.toLowerCase() === "pwsh"
      ? "PowerShell 7 (pwsh)"
      : "Windows PowerShell 5.1 (powershell.exe)";
  }
  return info.name || "sh";
}

export const shellInputSchema = z.object({
  command: z
    .union([z.string(), z.array(z.string()).min(1)])
    .describe(
      "Command to run in the platform shell (string) or executable argv array. Non-interactive; stdin is closed.",
    ),
  cwd: z.string().optional().describe("Optional workspace-relative working directory."),
  timeoutMs: z
    .number()
    .int()
    .min(1000)
    .max(1_800_000)
    .optional()
    .describe("Optional timeout in milliseconds (1000 to 1800000; default 120000)."),
  description: z
    .string()
    .max(200)
    .describe("REQUIRED. 5-10 word summary of what this command does, shown to the user."),
  env: z
    .record(z.string(), z.string())
    .optional()
    .describe("Optional non-secret environment variable overrides for the child process."),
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

/**
 * Builds the `shell` tool contract dynamically from `getShellInfo()`.
 */
export function buildShellContract(timeoutMs = 120_000): ToolContract<ShellInput, ShellOutput> {
  const shellDisplay = formatShellDisplayName();
  const timeoutSec = Math.round(timeoutMs / 1000);
  return defineToolContract({
    name: "shell",
    description: `Runs a command in ${shellDisplay}. Non-interactive; stdin is closed. Output capped at 30 KB. Times out after ${timeoutSec}s.`,
    inputSchema: shellInputSchema,
    outputSchema: shellOutputSchema,
    risk: "R2", // Base risk; dynamically elevated to R3 by riskOf()
    concurrencySafe: false,
    riskOf: (input: ShellInput) => {
      const analysis = classifyCommand(input.command);
      return analysis.risk;
    },
  });
}

export const shellContract: ToolContract<ShellInput, ShellOutput> = buildShellContract();

export interface ExecuteShellOptions {
  sandboxed?: boolean | undefined;
  envPassthrough?: string[] | undefined;
  signal?: AbortSignal | undefined;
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
    sandboxed: options?.sandboxed ?? false,
    signal: options?.signal,
    onOutput: options?.onOutput,
  });

  if (!runRes.ok && !runRes.timedOut) {
    return {
      ok: false,
      error: runRes.error || runRes.stderr || "Process execution failed",
      code: runRes.code || "PROCESS_FAILED",
    };
  }

  return {
    ok: true,
    data: {
      exitCode: runRes.timedOut ? null : runRes.exitCode,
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
