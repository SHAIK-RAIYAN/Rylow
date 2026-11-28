import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, resolveInJail } from "@rylow/sandbox";
import { z } from "zod";
import { defaultReadTracker, type ReadTracker } from "./read-tracker.js";

export const deletePathInputSchema = z.object({
  path: z
    .string()
    .describe("Workspace-relative file or directory path to move into .rylow/trash/."),
  recursive: z
    .boolean()
    .default(false)
    .describe("Required to delete non-empty directories (max 200 files)."),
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

async function countFilesInDir(dir: string): Promise<number> {
  let count = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      count += await countFilesInDir(path.join(dir, entry.name));
    } else {
      count += 1;
    }
  }
  return count;
}

export async function executeDeletePath(
  input: DeletePathInput,
  workspaceRoot: string,
  options?: ExecuteDeletePathOptions,
): Promise<ToolExecutionResult<DeletePathOutput>> {
  const check = resolveInJail(input.path, { workspaceRoot });
  if (!check.valid || !check.inJail) {
    return {
      ok: false,
      error: check.error || `PATH_OUTSIDE_WORKSPACE: '${input.path}'`,
      code: "PATH_OUTSIDE_WORKSPACE",
    };
  }

  if (check.isProtected) {
    return {
      ok: false,
      error: `PROTECTED_PATH: Cannot delete protected path '${input.path}'`,
      code: "PROTECTED_PATH",
    };
  }

  const canonicalRoot = canonicalWorkspaceRoot(workspaceRoot);
  const targetPath = check.resolvedPath;
  const relPath = path.relative(canonicalRoot, targetPath).replace(/\\/g, "/");

  // Refuse deleting workspace root
  if (relPath === "." || relPath === "") {
    return {
      ok: false,
      error: "POLICY_DENIED: Deleting workspace root is forbidden.",
      code: "POLICY_DENIED",
    };
  }
  if (!existsSync(targetPath)) {
    return {
      ok: false,
      error: `NOT_FOUND: Target path '${input.path}' does not exist`,
      code: "NOT_FOUND",
    };
  }

  const stat = await fs.stat(targetPath);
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
  const trashDir = path.join(canonicalRoot, ".rylow", "trash");
  await fs.mkdir(trashDir, { recursive: true });
  const ts = Date.now();
  const destName = `${ts}_${path.basename(targetPath)}`;
  const trashDest = path.join(trashDir, destName);

  try {
    await fs.rename(targetPath, trashDest);
  } catch {
    await fs.cp(targetPath, trashDest, { recursive: true });
    await fs.rm(targetPath, { recursive: true, force: true });
  }

  const tracker = options?.readTracker ?? defaultReadTracker;
  tracker.remove(relPath);

  const relTrashed = path.relative(canonicalRoot, trashDest).replace(/\\/g, "/");

  return {
    ok: true,
    data: {
      path: relPath,
      trashedTo: relTrashed,
      files: fileCount,
    },
  };
}
