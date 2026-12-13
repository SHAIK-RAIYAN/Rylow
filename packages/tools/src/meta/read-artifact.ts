import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { z } from "zod";

export const readArtifactInputSchema = z.object({
  id: z
    .string()
    .regex(/^sha256:[a-f0-9]{64}$/, "expected an artifact id like sha256:<64 hex chars>")
    .describe("Artifact id from a truncated tool result, e.g. 'sha256:3f2a...'."),
  offset: z.number().int().min(1).optional().describe("1-based line number to start at."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(2000)
    .optional()
    .describe("Maximum number of lines to return (default 500, max 2000)."),
});
export type ReadArtifactInput = z.infer<typeof readArtifactInputSchema>;

export const readArtifactOutputSchema = z.object({
  id: z.string(),
  totalLines: z.number(),
  startLine: z.number(),
  endLine: z.number(),
  content: z.string(),
});
export type ReadArtifactOutput = z.infer<typeof readArtifactOutputSchema>;

export const readArtifactContract: ToolContract<ReadArtifactInput, ReadArtifactOutput> =
  defineToolContract({
    name: "read_artifact",
    description:
      "Reads part of a large tool output that was saved as an artifact (the truncated result names its id). Returns a window of lines.",
    inputSchema: readArtifactInputSchema,
    outputSchema: readArtifactOutputSchema,
    risk: "R0",
    concurrencySafe: true,
  });

export interface ReadArtifactContext {
  readArtifact: (id: string) => Promise<Buffer>;
}

export async function executeReadArtifact(
  input: ReadArtifactInput,
  ctx: ReadArtifactContext,
): Promise<ToolExecutionResult<ReadArtifactOutput>> {
  let buf: Buffer;
  try {
    buf = await ctx.readArtifact(input.id);
  } catch {
    return {
      ok: false,
      error: `NOT_FOUND: no artifact '${input.id}' in this session`,
      code: "NOT_FOUND",
    };
  }
  const lines = buf.toString("utf8").split(/\r?\n/);
  const startLine = input.offset ?? 1;
  const limit = input.limit ?? 500;
  const endLine = Math.min(startLine + limit - 1, lines.length);
  return {
    ok: true,
    data: {
      id: input.id,
      totalLines: lines.length,
      startLine,
      endLine,
      content: lines.slice(startLine - 1, endLine).join("\n"),
    },
  };
}
