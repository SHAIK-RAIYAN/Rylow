import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, resolveInJail } from "@rylow/sandbox";
import { z } from "zod";
import { atomicWriteFile } from "./atomic-write.js";
import { detectEol, generateUnifiedDiff, hasUtf8Bom } from "./diff-util.js";
import { defaultReadTracker, type ReadTracker } from "./read-tracker.js";

export const editFileInputSchema = z.object({
  path: z.string().describe("Workspace-relative file path. Must be read with read_file first."),
  edits: z
    .array(
      z.object({
        old: z
          .string()
          .min(1)
          .describe(
            "Exact text to replace, copied from the file WITHOUT read_file line-number prefixes. Must match exactly once unless replaceAll is true.",
          ),
        new: z.string().describe("Replacement text to insert in place of 'old'."),
        replaceAll: z
          .boolean()
          .default(false)
          .describe("Replace every occurrence of 'old' when true instead of requiring uniqueness."),
      }),
    )
    .min(1)
    .max(50)
    .describe("Ordered list of 1 to 50 exact text replacements applied atomically."),
});
export type EditFileInput = z.infer<typeof editFileInputSchema>;

export const editFileOutputSchema = z.object({
  path: z.string(),
  applied: z.number(),
  sha256: z.string(),
  diff: z.string(),
});
export type EditFileOutput = z.infer<typeof editFileOutputSchema>;

export const editFileContract: ToolContract<EditFileInput, EditFileOutput> = defineToolContract({
  name: "edit_file",
  description:
    "Performs exact unique string replacements in a file with all-or-nothing atomicity, read-before-write check, and EOL preservation.",
  inputSchema: editFileInputSchema,
  outputSchema: editFileOutputSchema,
  risk: "R1",
  concurrencySafe: false,
});

export interface ExecuteEditFileOptions {
  readTracker?: ReadTracker | undefined;
  bypassReadCheck?: boolean | undefined;
}

/**
 * Searches for a whitespace-insensitive fuzzy match candidate to assist the model on NO_MATCH.
 */
function findFuzzyMatchHint(
  bufferText: string,
  oldPattern: string,
): { lineStart: number; lineEnd: number } | null {
  const bufLines = bufferText.split("\n");
  const oldLines = oldPattern
    .replace(/\r?\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/\s+/g, "").trim())
    .filter(Boolean);

  if (oldLines.length === 0) return null;

  const matches: Array<{ start: number; end: number }> = [];

  for (let i = 0; i <= bufLines.length - oldLines.length; i++) {
    let matched = true;
    for (let j = 0; j < oldLines.length; j++) {
      const curBufLine = bufLines[i + j]?.replace(/\s+/g, "").trim();
      const curOldLine = oldLines[j];
      if (curBufLine !== curOldLine) {
        matched = false;
        break;
      }
    }
    if (matched) {
      matches.push({ start: i + 1, end: i + oldLines.length });
    }
  }

  // Only return hint if there is a unique fuzzy candidate
  if (matches.length === 1 && matches[0]) {
    return { lineStart: matches[0].start, lineEnd: matches[0].end };
  }

  return null;
}

export async function executeEditFile(
  input: EditFileInput,
  workspaceRoot: string,
  options?: ExecuteEditFileOptions,
): Promise<ToolExecutionResult<EditFileOutput>> {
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
      error: `PROTECTED_PATH: Cannot edit protected path '${input.path}'`,
      code: "PROTECTED_PATH",
    };
  }

  const targetPath = check.resolvedPath;
  const relPath = path
    .relative(canonicalWorkspaceRoot(workspaceRoot), targetPath)
    .replace(/\\/g, "/");

  if (!existsSync(targetPath)) {
    return {
      ok: false,
      error: `NOT_FOUND: File '${relPath}' does not exist`,
      code: "NOT_FOUND",
    };
  }

  const tracker = options?.readTracker ?? defaultReadTracker;

  // Read-before-write check
  if (!options?.bypassReadCheck) {
    const recorded = tracker.get(relPath);
    if (!recorded) {
      return {
        ok: false,
        error: `NOT_READ: File '${relPath}' has not been read in this session. Call read_file first.`,
        code: "NOT_READ",
      };
    }

    const currentBuf = await fs.readFile(targetPath);
    const currentSha = createHash("sha256").update(currentBuf).digest("hex");
    if (currentSha !== recorded.sha256) {
      return {
        ok: false,
        error: `STALE_READ: File '${relPath}' has been modified externally since it was last read.`,
        code: "STALE_READ",
      };
    }
  }

  const rawBuf = await fs.readFile(targetPath);
  const existingBom = hasUtf8Bom(rawBuf);
  const originalContent = rawBuf.toString("utf8");
  const existingEol = detectEol(originalContent);

  // Normalize buffer and edits to LF for exact matching
  let workingBuffer = originalContent.replace(/\r\n/g, "\n");

  for (let idx = 0; idx < input.edits.length; idx++) {
    const edit = input.edits[idx];
    if (!edit) continue;

    const normOld = edit.old.replace(/\r\n/g, "\n");
    const normNew = edit.new.replace(/\r\n/g, "\n");

    // Count occurrences
    const occurrences: number[] = [];
    let searchPos = 0;
    while (searchPos < workingBuffer.length) {
      const foundIdx = workingBuffer.indexOf(normOld, searchPos);
      if (foundIdx === -1) break;
      occurrences.push(foundIdx);
      searchPos = foundIdx + normOld.length;
    }

    if (occurrences.length === 0) {
      const hint = findFuzzyMatchHint(workingBuffer, normOld);
      const hintMsg = hint ? ` Did you mean lines ${hint.lineStart}–${hint.lineEnd}?` : "";
      return {
        ok: false,
        error: `EDIT_NO_MATCH: Edit ${idx + 1} pattern not found in '${relPath}'.${hintMsg}`,
        code: "EDIT_NO_MATCH",
      };
    }

    if (occurrences.length > 1 && !edit.replaceAll) {
      // Calculate line numbers of occurrences
      const lineNumbers: number[] = occurrences.map((pos) => {
        return workingBuffer.slice(0, pos).split("\n").length;
      });

      return {
        ok: false,
        error: `EDIT_AMBIGUOUS: Edit ${idx + 1} pattern occurs ${occurrences.length} times in '${relPath}' (lines ${lineNumbers.slice(0, 3).join(", ")}). Use replaceAll: true or provide more context.`,
        code: "EDIT_AMBIGUOUS",
      };
    }

    // Apply replacement
    if (edit.replaceAll) {
      workingBuffer = workingBuffer.split(normOld).join(normNew);
    } else {
      const firstPos = occurrences[0];
      if (firstPos !== undefined) {
        workingBuffer =
          workingBuffer.slice(0, firstPos) +
          normNew +
          workingBuffer.slice(firstPos + normOld.length);
      }
    }
  }

  // All edits succeeded in memory! Write atomically.
  await atomicWriteFile(targetPath, workingBuffer, {
    eol: existingEol,
    bom: existingBom,
  });

  const finalBuf = await fs.readFile(targetPath);
  const finalSha = createHash("sha256").update(finalBuf).digest("hex");
  const stat = await fs.stat(targetPath);

  // Update read tracker
  tracker.record(relPath, finalSha, stat.mtimeMs);

  const diff = generateUnifiedDiff(relPath, originalContent, workingBuffer);

  return {
    ok: true,
    data: {
      path: relPath,
      applied: input.edits.length,
      sha256: finalSha,
      diff,
    },
  };
}
