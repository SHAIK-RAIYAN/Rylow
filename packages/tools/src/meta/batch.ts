import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { z } from "zod";

export const batchInputSchema = z.object({
  calls: z
    .array(
      z.object({
        tool: z.string().describe("Name of an R0 concurrency-safe read tool to invoke."),
        input: z
          .record(z.string(), z.unknown())
          .describe("Input arguments object matching the target tool's schema."),
      }),
    )
    .min(1)
    .max(12)
    .describe("1 to 12 independent read-only R0 tool calls to execute concurrently."),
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
    "Executes up to 12 R0 concurrency-safe read tools in parallel. Nested batches or modifying tools are forbidden.",
  inputSchema: batchInputSchema,
  outputSchema: batchOutputSchema,
  risk: "R0",
  concurrencySafe: false, // Outer batch is not itself concurrencySafe
});

export interface BatchExecutionContext {
  executeTool: (name: string, input: Record<string, unknown>) => Promise<ToolExecutionResult>;
  getToolRisk: (name: string) => { risk: string; concurrencySafe: boolean } | undefined;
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

    const info = ctx.getToolRisk(call.tool);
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
