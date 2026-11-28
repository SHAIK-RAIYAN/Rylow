import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { z } from "zod";
import { executeReadFile, type ReadFileOutput, readFileOutputSchema } from "./read-file.js";

export const readManyInputSchema = z.object({
  items: z
    .array(
      z.object({
        path: z
          .string()
          .describe("Workspace-relative file path. Forward slashes are fine on all platforms."),
        offset: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("1-based line number to start reading from."),
        limit: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Maximum number of lines to read from this file."),
      }),
    )
    .min(1)
    .max(20)
    .describe("List of 1 to 20 file read specifications."),
  maxTotalLines: z
    .number()
    .int()
    .max(6000)
    .default(3000)
    .describe("Shared total line budget across all files in the batch (default 3000, max 6000)."),
});
export type ReadManyInput = z.infer<typeof readManyInputSchema>;

export const readManyOutputSchema = z.object({
  files: z.array(
    z.union([
      readFileOutputSchema,
      z.object({
        path: z.string(),
        error: z.string(),
      }),
    ]),
  ),
});
export type ReadManyOutput = z.infer<typeof readManyOutputSchema>;

export const readManyContract: ToolContract<ReadManyInput, ReadManyOutput> = defineToolContract({
  name: "read_many",
  description:
    "Reads multiple files concurrently up to 20 files with a shared line budget. Individual errors do not fail the batch.",
  inputSchema: readManyInputSchema,
  outputSchema: readManyOutputSchema,
  risk: "R0",
  concurrencySafe: true,
});

export async function executeReadMany(
  input: ReadManyInput,
  workspaceRoot: string,
): Promise<ToolExecutionResult<ReadManyOutput>> {
  let linesRemaining = input.maxTotalLines;
  const results: Array<ReadFileOutput | { path: string; error: string }> = [];

  for (const item of input.items) {
    if (linesRemaining <= 0) {
      results.push({
        path: item.path,
        error: "Budget exceeded: maximum total lines reached for read_many batch",
      });
      continue;
    }

    const itemLimit = Math.min(item.limit ?? 2000, linesRemaining);
    const fileRes = await executeReadFile(
      {
        path: item.path,
        offset: item.offset,
        limit: itemLimit,
      },
      workspaceRoot,
    );

    if (fileRes.ok && fileRes.data) {
      results.push(fileRes.data);
      const linesReturned = fileRes.data.endLine - fileRes.data.startLine + 1;
      linesRemaining -= Math.max(0, linesReturned);
    } else {
      results.push({
        path: item.path,
        error: fileRes.error || "Failed to read file",
      });
    }
  }

  return {
    ok: true,
    data: {
      files: results,
    },
  };
}
