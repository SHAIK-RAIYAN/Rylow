import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { z } from "zod";

export const batchInputSchema = z.object({
  calls: z
    .array(
      z.object({
        tool: z.string().describe("Name of a read-only tool, e.g. read_file or grep."),
        input: z
          .record(z.string(), z.unknown())
          .describe("Arguments for that tool, as it would receive them directly."),
      }),
    )
    .min(1)
    .max(12)
    .describe("1-12 independent read-only calls to run in parallel."),
});
export type BatchInput = z.infer<typeof batchInputSchema>;

export const batchOutputSchema = z.object({
  results: z.array(
    z.object({
      tool: z.string(),
      ok: z.boolean(),
      output: z.unknown().optional(),
      error: z.string().optional(),
    }),
  ),
});
export type BatchOutput = z.infer<typeof batchOutputSchema>;

export const batchContract: ToolContract<BatchInput, BatchOutput> = defineToolContract({
  name: "batch",
  description:
    "Runs up to 12 independent read-only tool calls (read_file, grep, glob, list_dir, ...) in parallel and returns each result. Each input is validated like a direct call. Tools that modify anything, and nested batch calls, are rejected.",
  inputSchema: batchInputSchema,
  outputSchema: batchOutputSchema,
  risk: "R0",
  concurrencySafe: false, // Outer batch is not itself concurrencySafe
});

export interface BatchExecutionContext {
  executeTool: (name: string, input: Record<string, unknown>) => Promise<ToolExecutionResult>;
  /** Risk of one inner call (contract.riskOf(input) when the tool defines it). */
  getToolRisk: (
    name: string,
    input: Record<string, unknown>,
  ) => { risk: string; concurrencySafe: boolean } | undefined;
}

export async function executeBatch(
  input: BatchInput,
  ctx: BatchExecutionContext,
): Promise<ToolExecutionResult<BatchOutput>> {
  // 1. Validation: only R0, concurrencySafe tools are permitted inside batch
  for (const call of input.calls) {
    if (call.tool === "batch") {
      return {
        ok: false,
        error: "POLICY_DENIED: Nested batch calls are not permitted",
        code: "POLICY_DENIED",
      };
    }

    const info = ctx.getToolRisk(call.tool, call.input);
    if (!info) {
      return {
        ok: false,
        error: `TOOL_UNKNOWN: Unknown tool '${call.tool}' in batch`,
        code: "TOOL_UNKNOWN",
      };
    }

    if (info.risk !== "R0" || !info.concurrencySafe) {
      return {
        ok: false,
        error: `POLICY_DENIED: Only R0 concurrency-safe tools are permitted inside batch. '${call.tool}' is ${info.risk}.`,
        code: "POLICY_DENIED",
      };
    }
  }

  // 2. Concurrently execute all inner calls
  const promises = input.calls.map(async (call) => {
    try {
      const res = await ctx.executeTool(call.tool, call.input);
      return {
        tool: call.tool,
        ok: res.ok,
        output: res.data,
        error: res.error,
      };
    } catch (err: unknown) {
      return {
        tool: call.tool,
        ok: false,
        error: (err as Error).message || String(err),
      };
    }
  });

  const results = await Promise.all(promises);

  return {
    ok: true,
    data: {
      results,
    },
  };
}
