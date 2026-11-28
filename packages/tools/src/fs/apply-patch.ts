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

export const applyPatchInputSchema = z.object({
  patch: z
    .string()
    .describe("Patch payload in Rylow Envelope format or standard Unified Diff format."),
  dryRun: z
    .boolean()
    .default(false)
    .describe("Validate hunks and return preview diff without writing files when true."),
});
export type ApplyPatchInput = z.infer<typeof applyPatchInputSchema>;

export const patchFileResultSchema = z.object({
  path: z.string(),
  op: z.enum(["add", "update", "delete", "move"]),
  hunks: z.number(),
  movedFrom: z.string().optional(),
});
export type PatchFileResult = z.infer<typeof patchFileResultSchema>;

export const applyPatchOutputSchema = z.object({
  files: z.array(patchFileResultSchema),
  diff: z.string(),
});
export type ApplyPatchOutput = z.infer<typeof applyPatchOutputSchema>;

export const applyPatchContract: ToolContract<ApplyPatchInput, ApplyPatchOutput> =
  defineToolContract({
    name: "apply_patch",
    description:
      "Applies multi-file patches in Envelope or Unified Diff format with all-or-nothing atomicity and conflict detection.",
    inputSchema: applyPatchInputSchema,
    outputSchema: applyPatchOutputSchema,
    risk: "R1",
    concurrencySafe: false,
  });

export interface ExecuteApplyPatchOptions {
  readTracker?: ReadTracker | undefined;
  bypassReadCheck?: boolean | undefined;
}

interface ParsedHunk {
  contextLines: string[];
  oldLines: string[];
  newLines: string[];
}

interface ParsedFilePatch {
  path: string;
  op: "add" | "update" | "delete" | "move";
  movedFrom?: string;
  addContent?: string;
  hunks: ParsedHunk[];
}

/**
 * Parses envelope or unified diff patch into structured file operations.
 */
function parsePatch(rawPatch: string): ParsedFilePatch[] {
  const lines = rawPatch.replace(/\r\n/g, "\n").split("\n");
  const isEnvelope = lines.some((l) => l.trim().startsWith("*** Begin Patch"));

  if (isEnvelope) {
    return parseEnvelopePatch(lines);
  }
  return parseUnifiedDiffPatch(lines);
}

function parseEnvelopePatch(lines: string[]): ParsedFilePatch[] {
  const result: ParsedFilePatch[] = [];
  let currentFile: ParsedFilePatch | null = null;
  let currentHunk: ParsedHunk | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (trimmed.startsWith("*** Add File:")) {
      if (currentFile) result.push(currentFile);
      const filePath = trimmed.slice("*** Add File:".length).trim();
      currentFile = { path: filePath, op: "add", hunks: [] };
      currentHunk = null;
      continue;
    }

    if (trimmed.startsWith("*** Delete File:")) {
      if (currentFile) result.push(currentFile);
      const filePath = trimmed.slice("*** Delete File:".length).trim();
      currentFile = { path: filePath, op: "delete", hunks: [] };
      currentHunk = null;
      continue;
    }

    if (trimmed.startsWith("*** Update File:")) {
      if (currentFile) result.push(currentFile);
      const filePath = trimmed.slice("*** Update File:".length).trim();
      currentFile = { path: filePath, op: "update", hunks: [] };
      currentHunk = null;
      continue;
    }

    if (trimmed.startsWith("*** Move to:") && currentFile) {
      const newPath = trimmed.slice("*** Move to:".length).trim();
      currentFile.op = "move";
      currentFile.movedFrom = currentFile.path;
      currentFile.path = newPath;
      continue;
    }

    if (trimmed.startsWith("*** End Patch")) {
      break;
    }

    if (!currentFile) continue;

    if (currentFile.op === "add") {
      const addedLine = line.startsWith("+") ? line.slice(1) : line;
      currentFile.addContent =
        currentFile.addContent !== undefined
          ? `${currentFile.addContent}\n${addedLine}`
          : addedLine;
      continue;
    }

    if (currentFile.op === "update" || currentFile.op === "move") {
      if (line.startsWith("@@")) {
        currentHunk = { contextLines: [], oldLines: [], newLines: [] };
        currentFile.hunks.push(currentHunk);
        continue;
      }

      if (!currentHunk) {
        currentHunk = { contextLines: [], oldLines: [], newLines: [] };
        currentFile.hunks.push(currentHunk);
      }

      if (line.startsWith("-")) {
        const text = line.slice(1);
        currentHunk.oldLines.push(text);
      } else if (line.startsWith("+")) {
        const text = line.slice(1);
        currentHunk.newLines.push(text);
      } else {
        const text = line.startsWith(" ") ? line.slice(1) : line;
        currentHunk.oldLines.push(text);
        currentHunk.newLines.push(text);
        currentHunk.contextLines.push(text);
      }
    }
  }

  if (currentFile) {
    result.push(currentFile);
  }

  return result;
}

function parseUnifiedDiffPatch(lines: string[]): ParsedFilePatch[] {
  const result: ParsedFilePatch[] = [];
  let currentFile: ParsedFilePatch | null = null;
  let currentHunk: ParsedHunk | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";

    if (line.startsWith("--- ")) {
      if (currentFile) result.push(currentFile);
      const rawPath = line.slice(4).trim();
      const cleanPath = rawPath.replace(/^[ab]\//, "");
      currentFile = { path: cleanPath, op: "update", hunks: [] };
      currentHunk = null;
      continue;
    }

    if (line.startsWith("+++ ") && currentFile) {
      const rawPath = line.slice(4).trim();
      if (rawPath === "/dev/null") {
        currentFile.op = "delete";
      } else {
        const cleanPath = rawPath.replace(/^[ab]\//, "");
        if (currentFile.path === "/dev/null") {
          currentFile.op = "add";
          currentFile.path = cleanPath;
        } else if (currentFile.path !== cleanPath) {
          currentFile.op = "move";
          currentFile.movedFrom = currentFile.path;
          currentFile.path = cleanPath;
        }
      }
      continue;
    }

    if (!currentFile) continue;

    if (line.startsWith("@@")) {
      currentHunk = { contextLines: [], oldLines: [], newLines: [] };
      currentFile.hunks.push(currentHunk);
      continue;
    }

    if (currentHunk) {
      if (line.startsWith("-")) {
        currentHunk.oldLines.push(line.slice(1));
      } else if (line.startsWith("+")) {
        currentHunk.newLines.push(line.slice(1));
      } else if (line.startsWith(" ") || line === "") {
        const text = line.startsWith(" ") ? line.slice(1) : line;
        currentHunk.oldLines.push(text);
        currentHunk.newLines.push(text);
        currentHunk.contextLines.push(text);
      }
    }
  }

  if (currentFile) {
    result.push(currentFile);
  }

  return result;
}

/**
 * Applies a list of hunks to an in-memory string buffer.
 * Returns the modified string, or null if context match fails.
 */
function applyHunksToBuffer(
  buffer: string,
  hunks: ParsedHunk[],
): { ok: boolean; newBuffer?: string; failedHunkIndex?: number } {
  let lines = buffer.split("\n");

  for (let hIdx = 0; hIdx < hunks.length; hIdx++) {
    const hunk = hunks[hIdx];
    if (!hunk) continue;

    const targetOld = hunk.oldLines.join("\n");
    const targetNew = hunk.newLines.join("\n");

    const currentText = lines.join("\n");
    const matchIdx = currentText.indexOf(targetOld);

    if (matchIdx !== -1) {
      const before = currentText.slice(0, matchIdx);
      const after = currentText.slice(matchIdx + targetOld.length);
      const updated = before + targetNew + after;
      lines = updated.split("\n");
    } else {
      // Fuzzy whitespace assist check
      let fuzzyFound = false;
      const normTargetLines = hunk.oldLines.map((l) => l.trim()).filter(Boolean);

      for (let i = 0; i <= lines.length - normTargetLines.length; i++) {
        let match = true;
        for (let j = 0; j < normTargetLines.length; j++) {
          if (lines[i + j]?.trim() !== normTargetLines[j]) {
            match = false;
            break;
          }
        }
        if (match) {
          // Replace matching line range with new lines
          lines.splice(i, normTargetLines.length, ...hunk.newLines);
          fuzzyFound = true;
          break;
        }
      }

      if (!fuzzyFound) {
        return { ok: false, failedHunkIndex: hIdx };
      }
    }
  }

  return { ok: true, newBuffer: lines.join("\n") };
}

export async function executeApplyPatch(
  input: ApplyPatchInput,
  workspaceRoot: string,
  options?: ExecuteApplyPatchOptions,
): Promise<ToolExecutionResult<ApplyPatchOutput>> {
  const filePatches = parsePatch(input.patch);

  if (filePatches.length === 0) {
    return {
      ok: false,
      error: "INVALID_PATCH: No valid patch envelope or unified diff found",
      code: "INVALID_PATCH",
    };
  }

  const tracker = options?.readTracker ?? defaultReadTracker;
  const inMemoryChanges = new Map<
    string,
    {
      targetPath: string;
      relPath: string;
      op: "add" | "update" | "delete" | "move";
      movedFrom?: string | undefined;
      oldContent: string;
      newContent: string;
      eol: "\r\n" | "\n";
      bom: boolean;
      hunkCount: number;
    }
  >();

  // Validation phase: check paths, read-before-write, and simulate application
  for (const patch of filePatches) {
    const check = resolveInJail(patch.path, { workspaceRoot });
    if (!check.valid || !check.inJail) {
      return {
        ok: false,
        error: check.error || `PATH_OUTSIDE_WORKSPACE: '${patch.path}'`,
        code: "PATH_OUTSIDE_WORKSPACE",
      };
    }
    if (check.isProtected) {
      return {
        ok: false,
        error: `PROTECTED_PATH: Cannot patch protected path '${patch.path}'`,
        code: "PROTECTED_PATH",
      };
    }

    const targetPath = check.resolvedPath;
    const relPath = path
      .relative(canonicalWorkspaceRoot(workspaceRoot), targetPath)
      .replace(/\\/g, "/");
    const exists = existsSync(targetPath);

    if (patch.op === "add") {
      const content = patch.addContent ?? "";
      inMemoryChanges.set(relPath, {
        targetPath,
        relPath,
        op: "add",
        oldContent: "",
        newContent: content,
        eol: "\n",
        bom: false,
        hunkCount: 1,
      });
    } else if (patch.op === "delete") {
      if (!exists) {
        return {
          ok: false,
          error: `NOT_FOUND: File to delete '${relPath}' does not exist`,
          code: "NOT_FOUND",
        };
      }
      const rawBuf = await fs.readFile(targetPath);
      inMemoryChanges.set(relPath, {
        targetPath,
        relPath,
        op: "delete",
        oldContent: rawBuf.toString("utf8"),
        newContent: "",
        eol: "\n",
        bom: false,
        hunkCount: 1,
      });
    } else if (patch.op === "update" || patch.op === "move") {
      const sourcePath = patch.movedFrom
        ? resolveInJail(patch.movedFrom, { workspaceRoot }).resolvedPath
        : targetPath;

      if (!existsSync(sourcePath)) {
        return {
          ok: false,
          error: `NOT_FOUND: File to patch '${patch.movedFrom ?? relPath}' does not exist`,
          code: "NOT_FOUND",
        };
      }

      // Read-before-write check
      if (!options?.bypassReadCheck) {
        const checkSource = patch.movedFrom ?? relPath;
        const recorded = tracker.get(checkSource);
        if (!recorded) {
          return {
            ok: false,
            error: `NOT_READ: File '${checkSource}' has not been read in this session. Call read_file first.`,
            code: "NOT_READ",
          };
        }
        const sourceBuf = await fs.readFile(sourcePath);
        const currentSha = createHash("sha256").update(sourceBuf).digest("hex");
        if (currentSha !== recorded.sha256) {
          return {
            ok: false,
            error: `STALE_READ: File '${checkSource}' has been modified externally since it was last read.`,
            code: "STALE_READ",
          };
        }
      }

      const rawBuf = await fs.readFile(sourcePath);
      const bom = hasUtf8Bom(rawBuf);
      const oldText = rawBuf.toString("utf8");
      const eol = detectEol(oldText);
      const normText = oldText.replace(/\r\n/g, "\n");

      const simResult = applyHunksToBuffer(normText, patch.hunks);
      if (!simResult.ok) {
        return {
          ok: false,
          error: `PATCH_CONFLICT: Failed to apply hunk ${(simResult.failedHunkIndex ?? 0) + 1} to '${relPath}'. Expected context not found.`,
          code: "PATCH_CONFLICT",
        };
      }

      inMemoryChanges.set(relPath, {
        targetPath,
        relPath,
        op: patch.op,
        movedFrom: patch.movedFrom,
        oldContent: oldText,
        newContent: simResult.newBuffer ?? "",
        eol,
        bom,
        hunkCount: patch.hunks.length,
      });
    }
  }

  // Generate aggregate unified diff
  const diffs: string[] = [];
  const results: PatchFileResult[] = [];

  for (const item of inMemoryChanges.values()) {
    results.push({
      path: item.relPath,
      op: item.op,
      hunks: item.hunkCount,
      movedFrom: item.movedFrom,
    });
    const d = generateUnifiedDiff(item.relPath, item.oldContent, item.newContent);
    if (d) diffs.push(d);
  }

  // If dryRun, return simulation results without modifying filesystem
  if (input.dryRun) {
    return {
      ok: true,
      data: {
        files: results,
        diff: diffs.join("\n\n"),
      },
    };
  }

  // Apply phase: commit all changes atomically
  for (const item of inMemoryChanges.values()) {
    if (item.op === "delete") {
      const trashDir = path.join(workspaceRoot, ".rylow", "trash");
      await fs.mkdir(trashDir, { recursive: true });
      const trashDest = path.join(trashDir, `${Date.now()}_${path.basename(item.targetPath)}`);
      try {
        await fs.rename(item.targetPath, trashDest);
      } catch {
        await fs.rm(item.targetPath, { force: true });
      }
      tracker.remove(item.relPath);
    } else {
      if (item.op === "move" && item.movedFrom) {
        const oldCheck = resolveInJail(item.movedFrom, { workspaceRoot });
        try {
          await fs.rm(oldCheck.resolvedPath, { force: true });
        } catch {
          // ignore
        }
        tracker.remove(item.movedFrom);
      }

      await atomicWriteFile(item.targetPath, item.newContent, {
        eol: item.eol,
        bom: item.bom,
      });

      const writtenBuf = await fs.readFile(item.targetPath);
      const sha = createHash("sha256").update(writtenBuf).digest("hex");
      const stat = await fs.stat(item.targetPath);
      tracker.record(item.relPath, sha, stat.mtimeMs);
    }
  }

  return {
    ok: true,
    data: {
      files: results,
      diff: diffs.join("\n\n"),
    },
  };
}
