import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { classifyCommand, runProcess } from "@rylow/sandbox";
import { z } from "zod";

export const shellInputSchema = z.object({
  command: z.union([z.string(), z.array(z.string()).min(1)]),
  cwd: z.string().optional(),
  timeoutMs: z.number().int().min(1000).max(1_800_000).optional(),
  description: z.string().max(200),
  env: z.record(z.string(), z.string()).optional(),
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
  description:
    "Executes a command line or binary in a safe process environment with timeouts, output caps, and path confinement.",
  inputSchema: shellInputSchema,
  outputSchema: shellOutputSchema,
  risk: "R2", // Base risk; dynamically elevated to R3 by riskOf()
  concurrencySafe: false,
  riskOf: (input: ShellInput) => {
    const analysis = classifyCommand(input.command);
    return analysis.risk;
  },
});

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
