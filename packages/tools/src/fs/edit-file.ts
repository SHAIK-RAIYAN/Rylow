import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, isSecretPath, resolveInJail } from "@rylow/sandbox";
import { z } from "zod";
import { atomicWriteFile } from "./atomic-write.js";
import { detectEol, findClosestLine, generateUnifiedDiff, stripUtf8Bom } from "./diff-util.js";
import { defaultReadTracker, type ReadTracker } from "./read-tracker.js";

export const editFileInputSchema = z.object({
  path: z
    .string()
    .describe(
      "Workspace-relative file path. Forward slashes are fine on all platforms. The file must be read with read_file first.",
    ),
  edits: z
    .array(
      z.object({
        old: z
          .string()
          .min(1)
          .describe(
            "Exact text to replace, copied from the file WITHOUT read_file line-number prefixes. Must match exactly once unless replaceAll is true.",
          ),
        new: z.string().describe("Replacement text."),
        replaceAll: z
          .boolean()
          .default(false)
          .describe("Replace every occurrence of old instead of requiring a unique match."),
      }),
    )
    .min(1)
    .max(50)
    .describe("Replacements applied in order (1-50). If any edit fails, none are applied."),
});
export type EditFileInput = z.infer<typeof editFileInputSchema>;

export const editFileOutputSchema = z.object({
  path: z.string(),
  applied: z.number(),
  sha256: z.string(),
  diff: z.string(),
  note: z.string().optional(),
});
export type EditFileOutput = z.infer<typeof editFileOutputSchema>;

export const editFileContract: ToolContract<EditFileInput, EditFileOutput> = defineToolContract({
  name: "edit_file",
  description:
    "Replaces exact text in a file that was read with read_file. Each `old` must match exactly once (or set replaceAll) and must not include read_file line-number prefixes. All edits apply or none do; line endings and BOM are preserved. Errors show the closest matching lines to retry with.",
  inputSchema: editFileInputSchema,
  outputSchema: editFileOutputSchema,
  risk: "R1",
  // Editing a secret file (.env, keys) always asks, whatever the mode.
  riskOf: (input) => (isSecretPath(input.path) ? "R3" : "R1"),
  concurrencySafe: false,
});

export interface ExecuteEditFileOptions {
  readTracker?: ReadTracker | undefined;
  bypassReadCheck?: boolean | undefined;
  /**
   * Match and apply the edits in memory only: nothing is written and the read
   * tracker is not touched. Used for the approval preview.
   */
  dryRun?: boolean | undefined;
}

const LINE_NUMBER_PREFIX = /^\s*\d+(\t|→)/m;

/** Normalizes a line for loose matching: no whitespace, one quote style. */
const loose = (s: string) => s.replace(/\s+/g, "").replace(/[“”„‟"'`‘’]/g, '"');

/**
 * Finds whole-line blocks equal to `pattern` when whitespace and quote style are ignored.
 * Returns 0-based start lines and the number of lines each block spans.
 */
function findLooseMatches(bufLines: string[], pattern: string): { starts: number[]; span: number } {
  const lines = pattern.split("\n");
  while (lines.length > 0 && lines[0]?.trim() === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === "") lines.pop();
  const target = lines.map(loose);
  const starts: number[] = [];
  if (target.length === 0) return { starts, span: 0 };
  for (let i = 0; i + target.length <= bufLines.length; i++) {
    if (target.every((t, j) => loose(bufLines[i + j] ?? "") === t)) starts.push(i);
  }
  return { starts, span: target.length };
}

/** Builds the EDIT_NO_MATCH message with the best recovery hint for the model. */
function noMatchHint(bufLines: string[], pattern: string, looseStarts: number[]): string {
  if (LINE_NUMBER_PREFIX.test(pattern)) {
    return ' "old" contains read_file line-number prefixes — remove them and copy only the text after the tab.';
  }
  if (looseStarts.length > 1) {
    return ` It matches ignoring whitespace/quotes at lines ${looseStarts
      .slice(0, 5)
      .map((s) => s + 1)
      .join(", ")}; copy the exact text of one of them, with more surrounding lines.`;
  }
  const first = pattern.split("\n").find((l) => l.trim() !== "") ?? "";
  const closest = findClosestLine(bufLines, first);
  if (closest < 0) return " Re-read the file with read_file and copy the exact text.";
  const snippet = bufLines
    .slice(closest, closest + 5)
    .map((l, i) => `${closest + i + 1}\t${l}`)
    .join("\n");
  return ` Closest candidate:\n${snippet}\nCopy the exact text (without line numbers) from read_file output.`;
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
  if (!options?.bypassReadCheck && !options?.dryRun) {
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
  const { hasBom: existingBom, content: originalContent } = stripUtf8Bom(rawBuf);
  const existingEol = detectEol(originalContent);

  // Normalize buffer and edits to LF for exact matching
  let workingBuffer = originalContent.replace(/\r\n/g, "\n");
  const notes: string[] = [];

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
      const bufLines = workingBuffer.split("\n");
      const { starts, span } = LINE_NUMBER_PREFIX.test(normOld)
        ? { starts: [], span: 0 }
        : findLooseMatches(bufLines, normOld);
      const start = starts[0];
      if (starts.length === 1 && start !== undefined) {
        // Only whitespace or quote style differs, and the candidate is unique: apply it there.
        const replacement =
          normOld.endsWith("\n") && normNew.endsWith("\n") ? normNew.slice(0, -1) : normNew;
        bufLines.splice(start, span, ...replacement.split("\n"));
        workingBuffer = bufLines.join("\n");
        notes.push(
          `edit ${idx + 1} applied at lines ${start + 1}-${start + span} ignoring whitespace/quote differences`,
        );
        continue;
      }
      return {
        ok: false,
        error: `EDIT_NO_MATCH: Edit ${idx + 1} pattern not found in '${relPath}'.${noMatchHint(bufLines, normOld, starts)}`,
        code: "EDIT_NO_MATCH",
      };
    }

    if (occurrences.length > 1 && !edit.replaceAll) {
      const lineNumbers = occurrences.map((pos) => workingBuffer.slice(0, pos).split("\n").length);
      return {
        ok: false,
        error: `EDIT_AMBIGUOUS: Edit ${idx + 1} pattern occurs ${occurrences.length} times in '${relPath}' (lines ${lineNumbers.slice(0, 10).join(", ")}) — include more surrounding lines or set replaceAll: true.`,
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

  if (options?.dryRun) {
    return {
      ok: true,
      data: {
        path: relPath,
        applied: input.edits.length,
        sha256: "",
        diff: generateUnifiedDiff(relPath, originalContent, workingBuffer),
        ...(notes.length > 0 ? { note: notes.join("; ") } : {}),
      },
    };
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
      ...(notes.length > 0 ? { note: notes.join("; ") } : {}),
    },
  };
}
