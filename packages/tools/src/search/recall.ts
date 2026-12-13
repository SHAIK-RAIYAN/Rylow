import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { z } from "zod";

export const recallHitSchema = z.object({
  event: z.string(),
  turn: z.number().int(),
  kind: z.string(),
  snippet: z.string(),
  score: z.number(),
  trust: z.string().optional(),
});
export type RecallHit = z.infer<typeof recallHitSchema>;

export const recallInputSchema = z.object({
  query: z.string().describe("Search keywords or exact phrases to locate in session history"),
  kinds: z
    .array(z.enum(["user", "assistant", "tool", "summary", "decision", "event"]))
    .optional()
    .describe("Optional event kind filters"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(20)
    .default(10)
    .describe("Maximum hits to return (default 10, max 20)"),
  around: z
    .string()
    .optional()
    .describe("Optional target event ID to retrieve neighboring ±3 context events"),
});
export type RecallInput = z.infer<typeof recallInputSchema>;

export const recallOutputSchema = z.object({
  hits: z.array(recallHitSchema),
  note: z.string().optional(),
});
export type RecallOutput = z.infer<typeof recallOutputSchema>;

export const recallContract: ToolContract<RecallInput, RecallOutput> = defineToolContract({
  name: "recall",
  description:
    "Search historical session events, tool outputs, messages, and decisions via SQLite FTS5 index. Use to retrieve exact details without guessing.",
  inputSchema: recallInputSchema,
  outputSchema: recallOutputSchema,
  risk: "R0",
  concurrencySafe: true,
});

export interface RecallExecutionContext {
  searchRecall?: (options: {
    query: string;
    kinds?: string[] | undefined;
    limit?: number | undefined;
    around?: string | undefined;
  }) =>
    | Promise<{ hits: RecallHit[]; note?: string | undefined }>
    | { hits: RecallHit[]; note?: string | undefined };
}

export async function executeRecall(
  input: RecallInput,
  ctx?: RecallExecutionContext,
): Promise<ToolExecutionResult<RecallOutput>> {
  if (ctx?.searchRecall) {
    try {
      const result = await ctx.searchRecall({
        query: input.query,
        kinds: input.kinds,
        limit: input.limit ?? 10,
        around: input.around,
      });
      return {
        ok: true,
        data: {
          // Tool output is untrusted data: keep it fenced so recalled text cannot pose as instructions.
          hits: result.hits.map((h) =>
            h.trust === "untrusted"
              ? {
                  ...h,
                  snippet: `<untrusted source="recall:${h.kind}">\n${h.snippet}\n</untrusted>`,
                }
              : h,
          ),
          note: result.note,
        },
      };
    } catch (err) {
      return {
        ok: false,
        error: `Recall search failed: ${err instanceof Error ? err.message : String(err)}`,
        data: { hits: [] },
      };
    }
  }

  return {
    ok: true,
    data: {
      hits: [],
      note: "Recall unavailable: No FTS index attached (the session index needs node:sqlite with FTS5, Node >= 22.5).",
    },
  };
}
