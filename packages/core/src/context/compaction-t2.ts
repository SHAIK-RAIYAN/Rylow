import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import type { CompactionSummary, TaskLedger } from "@rylow/protocol";
import { resolveInJail } from "@rylow/sandbox";
import type { CandidateFile } from "./budgeter.js";
import { estimateTokens } from "./estimator.js";

export interface ReattachWorkingSetOptions {
  workspaceRoot: string;
  ledger: TaskLedger;
  summary?: CompactionSummary | undefined;
  maxFiles?: number | undefined; // default 5 (per L1 / Anthropic effective context engineering)
  workingSetMaxTokens?: number | undefined; // default 24000
  anchorLinePadding?: number | undefined; // default 40 lines around anchor
  maxLinesPerFile?: number | undefined; // default 500 lines before trimming around anchors
}

export interface AttachedFile extends CandidateFile {
  mtimeMs: number;
  tokens: number;
  truncated: boolean;
  anchorLines?: [number, number] | undefined;
}

export interface OmittedFileNotice {
  path: string;
  reason: "not_found" | "out_of_jail" | "budget_exceeded" | "read_error";
  details?: string | undefined;
}

export interface ReattachWorkingSetResult {
  files: AttachedFile[];
  totalTokens: number;
  omitted: OmittedFileNotice[];
  staleAvoided: string[];
}

/**
 * Parses anchor line numbers from strings like "path/to/file.ts:42" or "line 15".
 */
function findAnchorLine(filePath: string, ledger: TaskLedger): number | null {
  // Check checks failing test lines
  for (const chk of ledger.checks) {
    for (const fail of chk.failing) {
      if (fail.includes(filePath)) {
        const match = fail.match(/:(\d+)/);
        if (match?.[1]) {
          const line = Number.parseInt(match[1], 10);
          if (!Number.isNaN(line) && line > 0) {
            return line;
          }
        }
      }
    }
  }
  return null;
}

/**
 * Extracts candidate file paths mentioned in a string (e.g. from nextActions).
 */
function extractPathsFromText(text: string): string[] {
  const matches = text.match(/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.[a-zA-Z0-9]+/g);
  return matches ?? [];
}

/**
 * Tier 2 Compaction: Re-attaches working-set files fresh from disk.
 *
 * Rules:
 * 1. Re-reads fresh from disk; never re-attaches stale in-memory cached copies.
 * 2. Selects the last N files (default 5, per L1) touched by tools, plus files in nextActions.
 * 3. Enforces workspace path jail.
 * 4. Truncates large files (> maxLinesPerFile) to windows around anchors ± anchorLinePadding.
 * 5. Bounded by workingSetMaxTokens.
 */
export async function reattachWorkingSetT2(
  options: ReattachWorkingSetOptions,
): Promise<ReattachWorkingSetResult> {
  const maxFiles = options.maxFiles ?? 5;
  const workingSetMaxTokens = options.workingSetMaxTokens ?? 24000;
  const padding = options.anchorLinePadding ?? 40;
  const maxLines = options.maxLinesPerFile ?? 500;

  const candidatePaths: string[] = [];
  const seenPaths = new Set<string>();

  // 1. Collect last N files touched in ledger.filesChanged (in reverse order, most recent first)
  const reversedFiles = [...options.ledger.filesChanged].reverse();
  for (const fc of reversedFiles) {
    const norm = fc.path.replace(/\\/g, "/");
    if (!seenPaths.has(norm)) {
      seenPaths.add(norm);
      candidatePaths.push(norm);
    }
    if (candidatePaths.length >= maxFiles) {
      break;
    }
  }

  // 2. Add files named in summary nextActions if space allows
  if (options.summary?.nextActions) {
    for (const action of options.summary.nextActions) {
      const extracted = extractPathsFromText(action);
      for (const p of extracted) {
        const norm = p.replace(/\\/g, "/");
        if (!seenPaths.has(norm)) {
          seenPaths.add(norm);
          candidatePaths.push(norm);
        }
      }
    }
  }

  const attachedFiles: AttachedFile[] = [];
  const omitted: OmittedFileNotice[] = [];
  const staleAvoided: string[] = [];
  let totalTokens = 0;

  for (const relPath of candidatePaths) {
    // Check path jail
    const jailCheck = resolveInJail(relPath, { workspaceRoot: options.workspaceRoot });
    if (!jailCheck.valid || !jailCheck.inJail || !jailCheck.resolvedPath) {
      omitted.push({
        path: relPath,
        reason: "out_of_jail",
        details: jailCheck.error ?? "Path escapes workspace jail",
      });
      continue;
    }

    const absPath = jailCheck.resolvedPath;

    // Check disk existence: NEVER attach stale in-memory copies if deleted from disk!
    if (!existsSync(absPath)) {
      omitted.push({
        path: relPath,
        reason: "not_found",
        details: "File does not exist on disk; dropped to prevent stale copy re-attachment",
      });
      continue;
    }

    // Read fresh from disk
    try {
      const stat = await fs.stat(absPath);
      const rawContent = await fs.readFile(absPath, "utf8");
      staleAvoided.push(relPath);

      // Check if file is large and needs trimming around anchor
      const lines = rawContent.split(/\r?\n/);
      let content = rawContent;
      let truncated = false;
      let anchorRange: [number, number] | undefined;

      if (lines.length > maxLines) {
        const anchor = findAnchorLine(relPath, options.ledger) ?? Math.floor(lines.length / 2);
        const start = Math.max(1, anchor - padding);
        const end = Math.min(lines.length, anchor + padding);

        const selectedLines = lines.slice(start - 1, end);
        const windowParts: string[] = [];
        if (start > 1) {
          windowParts.push(`⟦lines 1–${start - 1} omitted⟧`);
        }
        windowParts.push(...selectedLines);
        if (end < lines.length) {
          windowParts.push(`⟦lines ${end + 1}–${lines.length} omitted⟧`);
        }
        content = windowParts.join("\n");
        truncated = true;
        anchorRange = [start, end];
      }

      const fileTokens = estimateTokens(content);

      // Check budget
      if (totalTokens + fileTokens > workingSetMaxTokens && attachedFiles.length > 0) {
        omitted.push({
          path: relPath,
          reason: "budget_exceeded",
          details: `Requires ${fileTokens} tokens, would exceed limit of ${workingSetMaxTokens}`,
        });
        continue;
      }

      totalTokens += fileTokens;
      attachedFiles.push({
        path: relPath,
        content,
        mtimeMs: stat.mtimeMs,
        tokens: fileTokens,
        truncated,
        anchorLines: anchorRange,
        edited: options.ledger.filesChanged.some(
          (f) => f.path === relPath && f.ops.includes("edit"),
        ),
        readRecently: true,
      });
    } catch (err) {
      omitted.push({
        path: relPath,
        reason: "read_error",
        details: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    files: attachedFiles,
    totalTokens,
    omitted,
    staleAvoided,
  };
}
