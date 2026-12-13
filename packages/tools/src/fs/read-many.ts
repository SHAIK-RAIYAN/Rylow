import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { z } from "zod";
import {
  type ExecuteReadFileOptions,
  executeReadFile,
  type ReadFileOutput,
  readFileOutputSchema,
} from "./read-file.js";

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
    .describe("Files to read (1-20), each with an optional line range."),
  maxTotalLines: z
    .number()
    .int()
    .max(6000)
    .default(3000)
    .describe("Line budget shared by all files (default 3000, max 6000)."),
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
    "Reads up to 20 files in one call with a shared line budget (default 3000 lines). Output per file matches read_file; a failing file reports its error without failing the others.",
  inputSchema: readManyInputSchema,
  outputSchema: readManyOutputSchema,
  risk: "R0",
  concurrencySafe: true,
});

export async function executeReadMany(
  input: ReadManyInput,
  workspaceRoot: string,
  options?: ExecuteReadFileOptions,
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
      options,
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
