import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, moveToTrash } from "@rylow/sandbox";
import { z } from "zod";
import { resolveEntry } from "./entry-path.js";
import { type ReadTracker, trackerForRoot } from "./read-tracker.js";

export const deletePathInputSchema = z.object({
  path: z
    .string()
    .describe("Workspace-relative path to delete (moved to .rylow/trash/, not destroyed)."),
  recursive: z.boolean().default(false).describe("Required to delete a non-empty directory."),
});
export type DeletePathInput = z.infer<typeof deletePathInputSchema>;

export const deletePathOutputSchema = z.object({
  path: z.string(),
  trashedTo: z.string().nullable(),
  files: z.number(),
});
export type DeletePathOutput = z.infer<typeof deletePathOutputSchema>;

export const deletePathContract: ToolContract<DeletePathInput, DeletePathOutput> =
  defineToolContract({
    name: "delete_path",
    description:
      "Safely deletes a path by moving it into .rylow/trash/. Recursive deletes of >200 files or workspace root are refused.",
    inputSchema: deletePathInputSchema,
    outputSchema: deletePathOutputSchema,
    risk: "R3",
    concurrencySafe: false,
  });

export interface ExecuteDeletePathOptions {
  readTracker?: ReadTracker | undefined;
}

const MAX_DELETE_FILES = 200;

/** Counts files under dir, stopping as soon as the count passes the limit. */
async function countFilesInDir(dir: string, limit = MAX_DELETE_FILES): Promise<number> {
  let count = 0;
  const stack = [dir];
  while (stack.length > 0 && count <= limit) {
    const cur = stack.pop() as string;
    const entries = await fs.readdir(cur, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) stack.push(path.join(cur, entry.name));
      else count += 1;
      if (count > limit) break;
    }
  }
  return count;
}

export async function executeDeletePath(
  input: DeletePathInput,
  workspaceRoot: string,
  options?: ExecuteDeletePathOptions,
): Promise<ToolExecutionResult<DeletePathOutput>> {
  // Act on the entry itself: deleting a symlink removes the link, not its target.
  const check = resolveEntry(input.path, workspaceRoot);
  if (!check.ok) return check;

  if (check.isProtected) {
    return {
      ok: false,
      error: `PROTECTED_PATH: Cannot delete protected path '${input.path}'`,
      code: "PROTECTED_PATH",
    };
  }

  const targetPath = check.path;
  const relPath = check.rel;

  // Refuse deleting workspace root
  if (relPath === "." || relPath === "") {
    return {
      ok: false,
      error: "POLICY_DENIED: Deleting workspace root is forbidden.",
      code: "POLICY_DENIED",
    };
  }
  if (!existsSync(targetPath) && !check.isSymlink) {
    return {
      ok: false,
      error: `NOT_FOUND: Target path '${input.path}' does not exist`,
      code: "NOT_FOUND",
    };
  }

  const stat = await fs.lstat(targetPath);
  let fileCount = 1;

  if (stat.isDirectory()) {
    if (!input.recursive) {
      return {
        ok: false,
        error: `IS_DIRECTORY: '${input.path}' is a directory. Set recursive: true to delete.`,
        code: "IS_DIRECTORY",
      };
    }
    fileCount = await countFilesInDir(targetPath);
    if (fileCount > 200) {
      return {
        ok: false,
        error: `POLICY_DENIED: Recursive delete of ${fileCount} files exceeds safety limit of 200 files.`,
        code: "POLICY_DENIED",
      };
    }
  }

  // Move to .rylow/trash/
  const trashDest = await moveToTrash(workspaceRoot, targetPath);

  const tracker = options?.readTracker ?? trackerForRoot(workspaceRoot);
  tracker.remove(relPath);

  const relTrashed = path
    .relative(canonicalWorkspaceRoot(workspaceRoot), trashDest)
    .replace(/\\/g, "/");

  return {
    ok: true,
    data: {
      path: relPath,
      trashedTo: relTrashed,
      files: fileCount,
    },
  };
}
