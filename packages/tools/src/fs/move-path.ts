import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, moveToTrash } from "@rylow/sandbox";
import { z } from "zod";
import { resolveEntry } from "./entry-path.js";
import { type ReadTracker, trackerForRoot } from "./read-tracker.js";

export const movePathInputSchema = z.object({
  from: z.string().describe("Workspace-relative path of the file or directory to move."),
  to: z.string().describe("Workspace-relative destination path."),
  overwrite: z.boolean().default(false).describe("Replace the destination if it already exists."),
});
export type MovePathInput = z.infer<typeof movePathInputSchema>;

export const movePathOutputSchema = z.object({
  from: z.string(),
  to: z.string(),
  replacedTrashedTo: z.string().optional(),
});
export type MovePathOutput = z.infer<typeof movePathOutputSchema>;

export const movePathContract: ToolContract<MovePathInput, MovePathOutput> = defineToolContract({
  name: "move_path",
  description:
    "Moves or renames a file or directory within the workspace. overwrite replaces the target (the old one goes to .rylow/trash/) and asks for approval.",
  inputSchema: movePathInputSchema,
  outputSchema: movePathOutputSchema,
  risk: "R1",
  // overwrite replaces an existing path (trashed, but still destructive): always ask.
  riskOf: (input) => (input.overwrite ? "R3" : "R1"),
  concurrencySafe: false,
});

export interface ExecuteMovePathOptions {
  readTracker?: ReadTracker | undefined;
  /** Skip the "destination must have been read" check (previews, tests). */
  bypassReadCheck?: boolean | undefined;
}

const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

/** Renames, retrying briefly when Windows holds the file (antivirus, indexer, editor). */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      if (!RETRY_CODES.has(code) || attempt >= 4) throw err;
      await new Promise((r) => setTimeout(r, 40 * (attempt + 1)));
    }
  }
}

export async function executeMovePath(
  input: MovePathInput,
  workspaceRoot: string,
  options?: ExecuteMovePathOptions,
): Promise<ToolExecutionResult<MovePathOutput>> {
  const from = resolveEntry(input.from, workspaceRoot);
  if (!from.ok) return from;
  const to = resolveEntry(input.to, workspaceRoot);
  if (!to.ok) return to;

  if (from.isProtected || to.isProtected) {
    return {
      ok: false,
      error: "PROTECTED_PATH: Cannot move protected path",
      code: "PROTECTED_PATH",
    };
  }

  if (!existsSync(from.path) && !from.isSymlink) {
    return {
      ok: false,
      error: `NOT_FOUND: Source path '${input.from}' does not exist`,
      code: "NOT_FOUND",
    };
  }

  // Same file under another spelling (case-only rename on Windows/macOS), or the same path.
  let caseOnly = false;
  let destinationExists = existsSync(to.path) || to.isSymlink;
  if (destinationExists) {
    let same = false;
    try {
      same = realpathSync.native(from.path) === realpathSync.native(to.path);
    } catch {
      // fall through to the normal exists handling
    }
    if (same && from.path !== to.path && !from.isSymlink && !to.isSymlink) {
      caseOnly = true;
      destinationExists = false;
    } else if (same && from.path === to.path) {
      return {
        ok: false,
        error: "ALREADY_EXISTS: Source and target are the same path.",
        code: "ALREADY_EXISTS",
      };
    }
  }

  const rel = path.relative(from.path, to.path);
  if (rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel) && !caseOnly) {
    return {
      ok: false,
      error: "INVALID_MOVE: Cannot move a directory into itself.",
      code: "INVALID_MOVE",
    };
  }

  if (destinationExists && !input.overwrite) {
    return {
      ok: false,
      error:
        "ALREADY_EXISTS: Target path '" +
        input.to +
        "' already exists. Use overwrite: true to replace.",
      code: "ALREADY_EXISTS",
    };
  }

  // Replacing an existing file needs the same proof as editing it: it was read, and has not
  // changed since. (A directory destination cannot be read; R3 approval and the trash cover it.)
  if (destinationExists && input.overwrite && !options?.bypassReadCheck) {
    const destStat = await fs.stat(to.path).catch(() => undefined);
    if (destStat?.isFile()) {
      const tracker = options?.readTracker ?? trackerForRoot(workspaceRoot);
      const recorded = tracker.get(to.rel);
      if (!recorded) {
        return {
          ok: false,
          error: `NOT_READ: '${to.rel}' already exists and has not been read in this session. Call read_file on it first, or move to a new name.`,
          code: "NOT_READ",
        };
      }
      const sha = createHash("sha256")
        .update(await fs.readFile(to.path))
        .digest("hex");
      if (sha !== recorded.sha256) {
        return {
          ok: false,
          error: `STALE_READ: '${to.rel}' has been modified since it was last read.`,
          code: "STALE_READ",
        };
      }
    }
  }

  // Ensure target parent directory exists
  await fs.mkdir(path.dirname(to.path), { recursive: true });

  // overwrite never destroys the destination: it goes to .rylow/trash first.
  let trashedTo: string | undefined;
  if (destinationExists && input.overwrite) {
    const dest = await moveToTrash(workspaceRoot, to.path);
    trashedTo = path.relative(canonicalWorkspaceRoot(workspaceRoot), dest).replace(/\\/g, "/");
  }

  try {
    if (caseOnly) {
      // Rename through a temporary name so the requested casing is applied.
      const tmp = path.join(
        path.dirname(from.path),
        `.${path.basename(from.path)}.${Math.random().toString(36).slice(2, 8)}.tmp`,
      );
      await renameWithRetry(from.path, tmp);
      await renameWithRetry(tmp, to.path);
    } else {
      await renameWithRetry(from.path, to.path);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") {
      return {
        ok: false,
        error: `MOVE_FAILED: ${(err as Error).message}`,
        code: "MOVE_FAILED",
      };
    }
    // Different file systems: copy, then remove the source.
    await fs.cp(from.path, to.path, { recursive: true, force: false, verbatimSymlinks: true });
    await fs.rm(from.path, { recursive: true, force: true });
  }

  const tracker = options?.readTracker ?? trackerForRoot(workspaceRoot);
  tracker.remove(from.rel);

  return {
    ok: true,
    data: {
      from: from.rel,
      to: to.rel,
      ...(trashedTo ? { replacedTrashedTo: trashedTo } : {}),
    },
  };
}
