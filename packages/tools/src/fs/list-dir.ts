import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { resolveInJail } from "@rylow/sandbox";
import { z } from "zod";

export const listDirInputSchema = z.object({
  path: z
    .string()
    .default(".")
    .describe("Workspace-relative directory path to list (default '.')."),
  depth: z
    .number()
    .int()
    .min(1)
    .max(6)
    .default(2)
    .describe("Maximum recursion depth (1 to 6, default 2)."),
  includeHidden: z
    .boolean()
    .default(false)
    .describe("Include dotfiles and hidden directories when true."),
  maxEntries: z
    .number()
    .int()
    .max(2000)
    .default(500)
    .describe("Maximum number of directory entries to list (max 2000)."),
});
export type ListDirInput = z.infer<typeof listDirInputSchema>;

export const listDirOutputSchema = z.object({
  root: z.string(),
  tree: z.string(),
  entries: z.number(),
  truncated: z.boolean(),
});
export type ListDirOutput = z.infer<typeof listDirOutputSchema>;

export const listDirContract: ToolContract<ListDirInput, ListDirOutput> = defineToolContract({
  name: "list_dir",
  description:
    "Lists files and directories in an indented ASCII tree up to a specified depth. Respects ignore files.",
  inputSchema: listDirInputSchema,
  outputSchema: listDirOutputSchema,
  risk: "R0",
  concurrencySafe: true,
});

/**
 * Standard directories and files ignored by default unless includeHidden is true.
 */
function shouldIgnore(name: string, includeHidden: boolean): boolean {
  if (!includeHidden && name.startsWith(".")) return true;
  if (name === "node_modules" || name === ".git" || name === "dist") return true;
  return false;
}

export async function executeListDir(
  input: ListDirInput,
  workspaceRoot: string,
): Promise<ToolExecutionResult<ListDirOutput>> {
  const check = resolveInJail(input.path || ".", { workspaceRoot });
  if (!check.valid || !check.inJail) {
    return {
      ok: false,
      error: check.error || `PATH_OUTSIDE_WORKSPACE: '${input.path}'`,
      code: "PATH_OUTSIDE_WORKSPACE",
    };
  }

  if (!existsSync(check.resolvedPath)) {
    return {
      ok: false,
      error: `NOT_FOUND: Directory not found at '${input.path}'`,
      code: "NOT_FOUND",
    };
  }

  const stat = await fs.stat(check.resolvedPath);
  if (!stat.isDirectory()) {
    return {
      ok: false,
      error: `NOT_A_DIRECTORY: '${input.path}' is a file, not a directory`,
      code: "NOT_A_DIRECTORY",
    };
  }

  const lines: string[] = [];
  let totalEntries = 0;
  let truncated = false;
  const maxEntries = input.maxEntries ?? 500;
  const maxDepth = input.depth ?? 2;

  async function walk(currentDir: string, currentDepth: number, indent: string): Promise<void> {
    if (currentDepth > maxDepth || truncated) return;

    let entries: string[];
    try {
      entries = await fs.readdir(currentDir);
    } catch {
      return;
    }

    entries.sort((a, b) => a.localeCompare(b));

    for (const entry of entries) {
      if (shouldIgnore(entry, input.includeHidden ?? false)) continue;

      if (totalEntries >= maxEntries) {
        truncated = true;
        return;
      }

      totalEntries += 1;
      const fullPath = path.join(currentDir, entry);

      let isDir = false;
      try {
        const entryStat = await fs.stat(fullPath);
        isDir = entryStat.isDirectory();
      } catch {
        continue;
      }

      lines.push(`${indent}${entry}${isDir ? "/" : ""}`);

      if (isDir) {
        await walk(fullPath, currentDepth + 1, `${indent}  `);
      }
    }
  }

  await walk(check.resolvedPath, 1, "");

  return {
    ok: true,
    data: {
      root: input.path || ".",
      tree: lines.join("\n"),
      entries: totalEntries,
      truncated,
    },
  };
}
