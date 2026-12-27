import { type Dirent, existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, GitIgnore, resolveInJail } from "@rylow/sandbox";
import { z } from "zod";

export const listDirInputSchema = z.object({
  path: z
    .string()
    .default(".")
    .describe("Workspace-relative directory to list (default: workspace root)."),
  depth: z
    .number()
    .int()
    .min(1)
    .max(6)
    .default(2)
    .describe("How many directory levels to descend (1-6, default 2)."),
  includeHidden: z.boolean().default(false).describe("Include dotfiles and dot-directories."),
  maxEntries: z
    .number()
    .int()
    .min(1)
    .max(2000)
    .default(500)
    .describe("Maximum entries to return (default 500)."),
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
    "Lists files and directories as an indented tree up to a depth (directories end with /, symlinks with @). Respects .gitignore and skips node_modules, .git and dist.",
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

  async function walk(
    currentDir: string,
    currentDepth: number,
    indent: string,
    ignore: GitIgnore,
  ): Promise<void> {
    if (currentDepth > maxDepth || truncated) return;

    let entries: Dirent[];
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (shouldIgnore(entry.name, input.includeHidden ?? false)) continue;
      const fullPath = path.join(currentDir, entry.name);
      // Symlinks are listed (marked with @) but never followed, so link loops terminate.
      const isLink = entry.isSymbolicLink();
      const isDir = entry.isDirectory();
      if (ignore.ignores(fullPath, isDir)) continue;

      if (totalEntries >= maxEntries) {
        truncated = true;
        return;
      }

      totalEntries += 1;
      lines.push(`${indent}${entry.name}${isDir ? "/" : isLink ? "@" : ""}`);

      if (isDir) {
        await walk(fullPath, currentDepth + 1, `${indent}  `, await ignore.descend(fullPath));
      }
    }
  }

  const root = canonicalWorkspaceRoot(workspaceRoot);
  await walk(check.resolvedPath, 1, "", await GitIgnore.forDir(root, check.resolvedPath));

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
