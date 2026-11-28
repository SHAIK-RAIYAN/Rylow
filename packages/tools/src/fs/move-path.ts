import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, resolveInJail } from "@rylow/sandbox";
import { z } from "zod";
import { defaultReadTracker, type ReadTracker } from "./read-tracker.js";

export const movePathInputSchema = z.object({
  from: z.string().describe("Workspace-relative source file or directory path."),
  to: z.string().describe("Workspace-relative destination file or directory path."),
  overwrite: z
    .boolean()
    .default(false)
    .describe("Overwrite destination if it already exists when true."),
});
export type MovePathInput = z.infer<typeof movePathInputSchema>;

export const movePathOutputSchema = z.object({
  from: z.string(),
  to: z.string(),
});
export type MovePathOutput = z.infer<typeof movePathOutputSchema>;

export const movePathContract: ToolContract<MovePathInput, MovePathOutput> = defineToolContract({
  name: "move_path",
  description: "Moves or renames a file or directory within the workspace.",
  inputSchema: movePathInputSchema,
  outputSchema: movePathOutputSchema,
  risk: "R1",
  concurrencySafe: false,
});

export interface ExecuteMovePathOptions {
  readTracker?: ReadTracker | undefined;
}

export async function executeMovePath(
  input: MovePathInput,
  workspaceRoot: string,
  options?: ExecuteMovePathOptions,
): Promise<ToolExecutionResult<MovePathOutput>> {
  const fromCheck = resolveInJail(input.from, { workspaceRoot });
  if (!fromCheck.valid || !fromCheck.inJail) {
    return {
      ok: false,
      error: fromCheck.error || `PATH_OUTSIDE_WORKSPACE: '${input.from}'`,
      code: "PATH_OUTSIDE_WORKSPACE",
    };
  }

  const toCheck = resolveInJail(input.to, { workspaceRoot });
  if (!toCheck.valid || !toCheck.inJail) {
    return {
      ok: false,
      error: toCheck.error || `PATH_OUTSIDE_WORKSPACE: '${input.to}'`,
      code: "PATH_OUTSIDE_WORKSPACE",
    };
  }

  if (fromCheck.isProtected || toCheck.isProtected) {
    return {
      ok: false,
      error: "PROTECTED_PATH: Cannot move protected path",
      code: "PROTECTED_PATH",
    };
  }

  if (!existsSync(fromCheck.resolvedPath)) {
    return {
      ok: false,
      error: `NOT_FOUND: Source path '${input.from}' does not exist`,
      code: "NOT_FOUND",
    };
  }

  if (existsSync(toCheck.resolvedPath) && !input.overwrite) {
    return {
      ok: false,
      error: `ALREADY_EXISTS: Target path '${input.to}' already exists. Use overwrite: true to replace.`,
      code: "ALREADY_EXISTS",
    };
  }

  // Ensure target parent directory exists
  await fs.mkdir(path.dirname(toCheck.resolvedPath), { recursive: true });

  try {
    await fs.rename(fromCheck.resolvedPath, toCheck.resolvedPath);
  } catch {
    // Fall back to copy + remove across file systems
    await fs.cp(fromCheck.resolvedPath, toCheck.resolvedPath, {
      recursive: true,
      force: input.overwrite,
    });
    await fs.rm(fromCheck.resolvedPath, { recursive: true, force: true });
  }

  const canonicalRoot = canonicalWorkspaceRoot(workspaceRoot);
  const fromRel = path.relative(canonicalRoot, fromCheck.resolvedPath).replace(/\\/g, "/");
  const toRel = path.relative(canonicalRoot, toCheck.resolvedPath).replace(/\\/g, "/");

  const tracker = options?.readTracker ?? defaultReadTracker;
  tracker.remove(fromRel);

  return {
    ok: true,
    data: {
      from: fromRel,
      to: toRel,
    },
  };
}
