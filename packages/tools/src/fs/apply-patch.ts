import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import {
  canonicalWorkspaceRoot,
  isSecretPath,
  moveToTrash,
  redactSecrets,
  resolveInJail,
} from "@rylow/sandbox";
import { z } from "zod";
import { type PreparedWrite, prepareAtomicWrite } from "./atomic-write.js";
import {
  decodeForEdit,
  detectEol,
  encodingError,
  findClosestLine,
  generateUnifiedDiff,
  introducesRedactionPlaceholder,
  REDACTED_WRITE_ERROR,
  restoreRegionEols,
} from "./diff-util.js";
import { findLineBlock, indentDelta, MATCH_TIERS, reindent } from "./match-tiers.js";
import { type ReadTracker, trackerForRoot } from "./read-tracker.js";

export const applyPatchInputSchema = z.object({
  patch: z
    .string()
    .describe(
      "Patch text: either a unified diff (---/+++ headers, @@ -a,b +c,d @@ hunks) or an envelope starting '*** Begin Patch' with '*** Add File: <path>', '*** Update File: <path>' (optionally followed by '*** Move to: <path>'), '*** Delete File: <path>' sections and ending '*** End Patch'. Paths are workspace-relative.",
    ),
  dryRun: z
    .boolean()
    .default(false)
    .describe("Validate the patch and report the result without writing files."),
});
export type ApplyPatchInput = z.infer<typeof applyPatchInputSchema>;

export const patchFileResultSchema = z.object({
  path: z.string(),
  op: z.enum(["add", "update", "delete", "move"]),
  hunks: z.number(),
  movedFrom: z.string().optional(),
  note: z.string().optional(),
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
    description: [
      "Applies a multi-file patch all-or-nothing: if any hunk fails, no file changes.",
      "Every hunk must match the file exactly once; include 2-3 unchanged context lines (prefixed with a space) around each change.",
      "Files you update, move or overwrite must be read with read_file first. Example:",
      "*** Begin Patch",
      "*** Update File: src/app.ts",
      "@@",
      "-const a = 1;",
      "+const a = 2;",
      "*** End Patch",
    ].join("\n"),
    inputSchema: applyPatchInputSchema,
    outputSchema: applyPatchOutputSchema,
    risk: "R1",
    // Patching a secret file (.env, keys) or deleting a file always asks, like delete_path.
    riskOf: (input) => {
      const hasDelete = safeParse(input.patch).some((p) => p.op === "delete");
      return hasDelete || patchPaths(input.patch).some(isSecretPath) ? "R3" : "R1";
    },
    concurrencySafe: false,
  });

export interface ExecuteApplyPatchOptions {
  readTracker?: ReadTracker | undefined;
  bypassReadCheck?: boolean | undefined;
}

interface HunkOp {
  kind: " " | "-" | "+";
  text: string;
}

interface ParsedHunk {
  ops: HunkOp[];
  /** 1-based old start line from the @@ header, when given. */
  oldStart?: number | undefined;
  oldCount?: number | undefined;
  /** Text after a bare "@@": a line (function or class header) that precedes the change. */
  context?: string | undefined;
  /** "*** End of File": the change sits at the end of the file. */
  atEof?: boolean | undefined;
}

interface ParsedFilePatch {
  path: string;
  op: "add" | "update" | "delete" | "move";
  movedFrom?: string;
  addContent?: string;
  hunks: ParsedHunk[];
}

type Failure = { ok: false; error: string; code: string };
const fail = (code: string, error: string): Failure => ({ ok: false, code, error });

const FULL_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const HINT_HEADER = /^@@ -(\d+)(?:,(\d+))?/;

function parseHunkHeader(line: string): { hunk: ParsedHunk; newCount?: number } {
  const full = FULL_HEADER.exec(line);
  if (full) {
    const oldCount = full[2] === undefined ? 1 : Number(full[2]);
    const newCount = full[4] === undefined ? 1 : Number(full[4]);
    return { hunk: { ops: [], oldStart: Number(full[1]), oldCount }, newCount };
  }
  const hint = HINT_HEADER.exec(line);
  if (hint) {
    const oldCount = hint[2] === undefined ? undefined : Number(hint[2]);
    return { hunk: { ops: [], oldStart: Number(hint[1]), oldCount } };
  }
  const context = line.slice(2).trim();
  return { hunk: { ops: [], ...(context ? { context } : {}) } };
}

/** Converts one hunk body line into an op. Returns undefined for "\ No newline" markers. */
function toOp(line: string): HunkOp | undefined {
  if (line.startsWith("\\")) return undefined;
  if (line.startsWith("-")) return { kind: "-", text: line.slice(1) };
  if (line.startsWith("+")) return { kind: "+", text: line.slice(1) };
  return { kind: " ", text: line.startsWith(" ") ? line.slice(1) : line };
}

/**
 * Collects hunk lines without counts. Raw empty lines are only kept when more hunk lines
 * follow, so blank separators before the next section don't become phantom context.
 */
class FreeHunkCollector {
  private pendingBlanks = 0;
  constructor(private readonly hunk: ParsedHunk) {}
  push(line: string): void {
    if (line === "") {
      this.pendingBlanks++;
      return;
    }
    const op = toOp(line);
    if (!op) return;
    for (; this.pendingBlanks > 0; this.pendingBlanks--)
      this.hunk.ops.push({ kind: " ", text: "" });
    this.hunk.ops.push(op);
  }
}

/** Every path a patch touches (targets and move sources). */
export function patchPaths(rawPatch: string): string[] {
  return safeParse(rawPatch).flatMap((p) => (p.movedFrom ? [p.path, p.movedFrom] : [p.path]));
}

class PatchParseError extends Error {}

/** Like parsePatch, but a malformed patch yields no files (risk and path lookups). */
function safeParse(rawPatch: string): ParsedFilePatch[] {
  try {
    return parsePatch(rawPatch);
  } catch (err) {
    if (err instanceof PatchParseError) return [];
    throw err;
  }
}

/** Some models wrap the patch in a shell heredoc: apply_patch <<'EOF' ... EOF. */
const HEREDOC_OPEN = /^(?:apply_patch\s+)?<<-?\s*(['"]?)(\w+)\1\s*$/;

/**
 * Parses envelope or unified diff patch into structured file operations.
 */
function parsePatch(rawPatch: string): ParsedFilePatch[] {
  const lines = rawPatch.replace(/\r\n/g, "\n").split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const open = HEREDOC_OPEN.exec((lines[0] ?? "").trim());
  if (open && lines.length > 1) {
    lines.shift();
    if ((lines[lines.length - 1] ?? "").trim() === open[2]) lines.pop();
  }
  const isEnvelope = lines.some((l) => l.trim().startsWith("*** Begin Patch"));
  return isEnvelope ? parseEnvelopePatch(lines) : parseUnifiedDiffPatch(lines);
}

function parseEnvelopePatch(lines: string[]): ParsedFilePatch[] {
  const result: ParsedFilePatch[] = [];
  let current: ParsedFilePatch | null = null;
  let collector: FreeHunkCollector | null = null;
  let addLines: string[] = [];
  let addBlanks = 0;

  const finish = () => {
    if (!current) return;
    if (current.op === "add") {
      current.addContent = addLines.length > 0 ? `${addLines.join("\n")}\n` : "";
    }
    result.push(current);
    current = null;
  };
  const start = (filePath: string, op: ParsedFilePatch["op"]) => {
    finish();
    current = { path: filePath, op, hunks: [] };
    collector = null;
    addLines = [];
    addBlanks = 0;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "*** End of File") {
      const last = (current as ParsedFilePatch | null)?.hunks.at(-1);
      if (last) last.atEof = true;
      continue;
    }
    if (trimmed.startsWith("*** Begin Patch")) continue;
    if (trimmed.startsWith("*** End Patch")) break;
    if (trimmed.startsWith("*** Add File:")) {
      start(trimmed.slice("*** Add File:".length).trim(), "add");
      continue;
    }
    if (trimmed.startsWith("*** Delete File:")) {
      start(trimmed.slice("*** Delete File:".length).trim(), "delete");
      continue;
    }
    if (trimmed.startsWith("*** Update File:")) {
      start(trimmed.slice("*** Update File:".length).trim(), "update");
      continue;
    }

    const file = current as ParsedFilePatch | null;
    if (!file) continue;

    if (trimmed.startsWith("*** Move to:")) {
      file.op = "move";
      file.movedFrom = file.path;
      file.path = trimmed.slice("*** Move to:".length).trim();
      continue;
    }

    if (file.op === "add") {
      if (line === "") {
        addBlanks++;
        continue;
      }
      for (; addBlanks > 0; addBlanks--) addLines.push("");
      addLines.push(line.startsWith("+") ? line.slice(1) : line);
      continue;
    }

    if (file.op === "update" || file.op === "move") {
      if (line.startsWith("@@")) {
        const { hunk } = parseHunkHeader(line);
        file.hunks.push(hunk);
        collector = new FreeHunkCollector(hunk);
        continue;
      }
      if (!collector) {
        const hunk: ParsedHunk = { ops: [] };
        file.hunks.push(hunk);
        collector = new FreeHunkCollector(hunk);
      }
      collector.push(line);
    }
  }
  finish();
  return result;
}

/** Strips a/ b/ prefixes and trailing "\t<timestamp>" from a ---/+++ header path. */
function headerPath(raw: string): string {
  const p = (raw.split("\t")[0] ?? "").trim();
  return p === "/dev/null" ? p : p.replace(/^[ab]\//, "");
}

const isFileHeader = (lines: string[], i: number) =>
  (lines[i] ?? "").startsWith("--- ") && (lines[i + 1] ?? "").startsWith("+++ ");

function parseUnifiedDiffPatch(lines: string[]): ParsedFilePatch[] {
  const result: ParsedFilePatch[] = [];
  let current: ParsedFilePatch | null = null;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";

    if (isFileHeader(lines, i)) {
      if (current) result.push(current);
      const from = headerPath(line.slice(4));
      const to = headerPath((lines[i + 1] ?? "").slice(4));
      if (from === "/dev/null") current = { path: to, op: "add", hunks: [] };
      else if (to === "/dev/null") current = { path: from, op: "delete", hunks: [] };
      else if (from !== to) current = { path: to, op: "move", movedFrom: from, hunks: [] };
      else current = { path: to, op: "update", hunks: [] };
      i += 2;
      continue;
    }

    if (!current || !line.startsWith("@@")) {
      i++;
      continue;
    }

    const { hunk, newCount } = parseHunkHeader(line);
    current.hunks.push(hunk);
    i++;

    if (newCount !== undefined && hunk.oldCount !== undefined) {
      // Counted hunk: consume exactly oldCount/newCount lines, so removed lines such as
      // "-- comment" (rendered "--- comment") are never mistaken for file headers.
      let oldSeen = 0;
      let newSeen = 0;
      while (i < lines.length && (oldSeen < hunk.oldCount || newSeen < newCount)) {
        const op = toOp(lines[i] ?? "");
        i++;
        if (!op) continue;
        hunk.ops.push(op);
        if (op.kind !== "+") oldSeen++;
        if (op.kind !== "-") newSeen++;
      }
      while ((lines[i] ?? "").startsWith("\\")) i++;
      // A model that miscounts the @@ header leaves hunk lines behind. Dropping them
      // would apply half an edit, so fail instead.
      const next = lines[i] ?? "";
      if (
        i < lines.length &&
        /^[ +-]/.test(next) &&
        !isFileHeader(lines, i) &&
        !next.startsWith("diff --git")
      ) {
        throw new PatchParseError(
          `INVALID_PATCH: a hunk for '${current.path}' has more lines than its @@ header counts (-${hunk.oldCount} +${newCount}). Fix the counts or drop them.`,
        );
      }
      continue;
    }

    const collector = new FreeHunkCollector(hunk);
    while (i < lines.length) {
      const l = lines[i] ?? "";
      if (l.startsWith("@@") || l.startsWith("diff --git") || isFileHeader(lines, i)) break;
      collector.push(l);
      i++;
    }
  }

  if (current) result.push(current);

  for (const file of result) {
    if (file.op === "add" && file.addContent === undefined) {
      const added = file.hunks.flatMap((h) =>
        h.ops.filter((o) => o.kind === "+").map((o) => o.text),
      );
      file.addContent = added.length > 0 ? `${added.join("\n")}\n` : "";
    }
  }
  return result;
}

const clip = (s: string) => (s.length > 120 ? `${s.slice(0, 117)}...` : s);

/**
 * Applies hunks to the file's lines (LF-split). Each hunk's old block must match exactly once,
 * or the @@ line hint picks the nearest match. Falls back to a whitespace-insensitive match.
 */
function applyHunks(
  original: string[],
  hunks: ParsedHunk[],
  relPath: string,
): { ok: true; lines: string[]; fuzzy: boolean } | Failure {
  const lines = [...original];
  let delta = 0;
  let fuzzy = false;

  for (let hIdx = 0; hIdx < hunks.length; hIdx++) {
    const hunk = hunks[hIdx];
    if (!hunk) continue;
    const oldBlock = hunk.ops.filter((o) => o.kind !== "+").map((o) => o.text);
    const added = hunk.ops.filter((o) => o.kind === "+").map((o) => o.text);
    const hint = hunk.oldStart !== undefined ? hunk.oldStart - 1 + delta : undefined;

    if (oldBlock.length === 0) {
      if (hunk.oldStart === undefined) {
        return fail(
          "INVALID_PATCH",
          `INVALID_PATCH: hunk ${hIdx + 1} for '${relPath}' only adds lines; include context lines or an @@ -N,0 +M,K @@ header so the insertion point is known.`,
        );
      }
      // "@@ -N,0" inserts after line N; a bare "@@ -N" hint inserts before line N.
      const at = hunk.oldCount === 0 ? hunk.oldStart + delta : hunk.oldStart - 1 + delta;
      const pos = Math.max(0, Math.min(at, lines.length));
      lines.splice(pos, 0, ...added);
      delta += added.length;
      continue;
    }

    let tierName = "exact";
    let matches: number[] = [];
    for (const tier of MATCH_TIERS) {
      matches = findLineBlock(lines, oldBlock, tier.norm);
      if (matches.length > 0) {
        tierName = tier.name;
        break;
      }
    }
    const isFuzzy = tierName !== "exact" && tierName !== "rstrip";

    if (matches.length === 0) {
      const expected = oldBlock.find((l) => l.trim() !== "") ?? oldBlock[0] ?? "";
      const closest = findClosestLine(lines, expected);
      const near = hint !== undefined ? ` near line ${hint + 1}` : "";
      const candidate =
        closest >= 0
          ? `closest match at line ${closest + 1}: "${redactSecrets(clip(lines[closest] ?? ""))}"`
          : "no similar line found";
      return fail(
        "PATCH_CONFLICT",
        `PATCH_CONFLICT: hunk ${hIdx + 1} does not apply to '${relPath}': expected "${clip(expected)}"${near}; ${candidate}. Re-read the file and regenerate the hunk.`,
      );
    }

    let start = matches[0] ?? 0;
    if (matches.length > 1 && hunk.atEof) {
      // An end-of-file hunk belongs to the last place it matches, ideally flush with the end.
      const flush = matches.filter((m) => m + oldBlock.length >= lines.length - 1);
      start = flush.at(-1) ?? matches[matches.length - 1] ?? start;
    } else if (matches.length > 1 && hunk.context) {
      // "@@ def handler():" names a line before the change: take the first match after it.
      const ctx = hunk.context.trim();
      const ctxAt = lines.findIndex((l) => l.trim() === ctx || l.trim().startsWith(ctx));
      const after = ctxAt >= 0 ? matches.filter((m) => m > ctxAt) : [];
      if (after.length > 0) start = after[0] ?? start;
      else if (hint === undefined) {
        return fail(
          "PATCH_AMBIGUOUS",
          `PATCH_AMBIGUOUS: hunk ${hIdx + 1} for '${relPath}' matches several places and the context line "${clip(ctx)}" was not found before any of them`,
        );
      } else {
        start = matches.reduce((best, m) =>
          Math.abs(m - hint) < Math.abs(best - hint) ? m : best,
        );
      }
    } else if (matches.length > 1) {
      if (hint === undefined) {
        const at = matches
          .slice(0, 5)
          .map((m) => m + 1)
          .join(", ");
        return fail(
          "PATCH_AMBIGUOUS",
          `PATCH_AMBIGUOUS: hunk ${hIdx + 1} for '${relPath}' matches at lines ${at} — add more context lines`,
        );
      }
      start = matches.reduce((best, m) => (Math.abs(m - hint) < Math.abs(best - hint) ? m : best));
    }

    // A loose match means the model's indentation differs from the file's: shift the
    // added lines by the same amount so they line up with their surroundings.
    const indent = isFuzzy
      ? indentDelta(lines.slice(start, start + oldBlock.length), oldBlock)
      : undefined;
    const replacement: string[] = [];
    let pos = start;
    for (const op of hunk.ops) {
      if (op.kind === " ") {
        // Keep the file's own line (and indentation) for context lines.
        replacement.push(lines[pos] ?? op.text);
        pos++;
      } else if (op.kind === "-") {
        pos++;
      } else {
        replacement.push(...reindent([op.text], indent));
      }
    }
    lines.splice(start, oldBlock.length, ...replacement);
    delta += replacement.length - oldBlock.length;
    fuzzy ||= isFuzzy;
  }

  return { ok: true, lines, fuzzy };
}

/** In-memory view of one file while the patch is simulated. */
interface VirtualFile {
  targetPath: string;
  relPath: string;
  origExists: boolean;
  origContent: string;
  sha256: string;
  exists: boolean;
  /** LF-normalized content. */
  content: string;
  eol: "\r\n" | "\n";
  bom: boolean;
  /** Raw text the content was derived from; untouched lines keep its line endings. */
  regionBase?: string;
  /** True once read-before-write was verified or the file was produced by this patch. */
  verified: boolean;
}

export async function executeApplyPatch(
  input: ApplyPatchInput,
  workspaceRoot: string,
  options?: ExecuteApplyPatchOptions,
): Promise<ToolExecutionResult<ApplyPatchOutput>> {
  let filePatches: ParsedFilePatch[];
  try {
    filePatches = parsePatch(input.patch);
  } catch (err) {
    if (err instanceof PatchParseError) return fail("INVALID_PATCH", err.message);
    throw err;
  }

  if (filePatches.length === 0) {
    return fail("INVALID_PATCH", "INVALID_PATCH: No valid patch envelope or unified diff found");
  }

  const tracker = options?.readTracker ?? trackerForRoot(workspaceRoot);
  const root = canonicalWorkspaceRoot(workspaceRoot);
  const files = new Map<string, VirtualFile>();
  const keyOf = (rel: string) => (process.platform === "win32" ? rel.toLowerCase() : rel);

  /** Jail + protected check, then load the file (once) into the virtual view. */
  const load = async (p: string): Promise<VirtualFile | Failure> => {
    const check = resolveInJail(p, { workspaceRoot });
    if (!check.valid || !check.inJail) {
      return fail("PATH_OUTSIDE_WORKSPACE", check.error || `PATH_OUTSIDE_WORKSPACE: '${p}'`);
    }
    if (check.isProtected) {
      return fail("PROTECTED_PATH", `PROTECTED_PATH: Cannot patch protected path '${p}'`);
    }
    const relPath = path.relative(root, check.resolvedPath).replace(/\\/g, "/");
    const cached = files.get(keyOf(relPath));
    if (cached) return cached;

    const stat = await fs.stat(check.resolvedPath).catch(() => undefined);
    if (stat?.isDirectory()) {
      return fail("IS_DIRECTORY", `IS_DIRECTORY: '${relPath}' is a directory`);
    }
    const vf: VirtualFile = {
      targetPath: check.resolvedPath,
      relPath,
      origExists: false,
      origContent: "",
      sha256: "",
      exists: false,
      content: "",
      eol: "\n",
      bom: false,
      verified: false,
    };
    if (stat) {
      const buf = await fs.readFile(check.resolvedPath);
      const decoded = decodeForEdit(buf);
      if (!decoded.ok) {
        return fail("ENCODING_UNSUPPORTED", encodingError(relPath, decoded.encoding));
      }
      const { hasBom, content } = decoded;
      Object.assign(vf, {
        origExists: true,
        origContent: content,
        sha256: createHash("sha256").update(buf).digest("hex"),
        exists: true,
        content: content.replace(/\r\n/g, "\n"),
        eol: detectEol(content),
        bom: hasBom,
      });
    }
    files.set(keyOf(relPath), vf);
    return vf;
  };

  /** Read-before-write: an on-disk file must have been read, and not changed since. */
  const verifyRead = (vf: VirtualFile, unreadCode: "NOT_READ" | "FILE_EXISTS"): Failure | null => {
    if (vf.verified || options?.bypassReadCheck) return null;
    const recorded = tracker.get(vf.relPath);
    if (!recorded) {
      return unreadCode === "FILE_EXISTS"
        ? fail(
            "FILE_EXISTS",
            `FILE_EXISTS: '${vf.relPath}' already exists: use Update File or read it first`,
          )
        : fail(
            "NOT_READ",
            `NOT_READ: File '${vf.relPath}' has not been read in this session. Call read_file first.`,
          );
    }
    if (recorded.sha256 !== vf.sha256) {
      return fail(
        "STALE_READ",
        `STALE_READ: File '${vf.relPath}' has been modified externally since it was last read.`,
      );
    }
    vf.verified = true;
    return null;
  };

  const isFailure = (v: unknown): v is Failure =>
    typeof v === "object" && v !== null && (v as Failure).ok === false;

  const results: PatchFileResult[] = [];

  // Simulation phase: every check runs before anything touches disk.
  for (const patch of filePatches) {
    const target = await load(patch.path);
    if (isFailure(target)) return target;

    if (patch.op === "add") {
      if (target.exists) {
        const err = verifyRead(target, "FILE_EXISTS");
        if (err) return err;
      }
      target.exists = true;
      target.content = (patch.addContent ?? "").replace(/\r\n/g, "\n");
      target.verified = true;
      results.push({ path: target.relPath, op: "add", hunks: 1 });
      continue;
    }

    if (patch.op === "delete") {
      if (!target.exists) {
        return fail("NOT_FOUND", `NOT_FOUND: File to delete '${target.relPath}' does not exist`);
      }
      const delErr = verifyRead(target, "NOT_READ");
      if (delErr) return delErr;
      target.exists = false;
      target.content = "";
      results.push({ path: target.relPath, op: "delete", hunks: 1 });
      continue;
    }

    const source = patch.movedFrom ? await load(patch.movedFrom) : target;
    if (isFailure(source)) return source;
    if (!source.exists) {
      return fail("NOT_FOUND", `NOT_FOUND: File to patch '${source.relPath}' does not exist`);
    }
    const readErr = verifyRead(source, "NOT_READ");
    if (readErr) return readErr;
    if (patch.op === "update" && patch.hunks.length === 0) {
      return fail(
        "INVALID_PATCH",
        `INVALID_PATCH: the update for '${source.relPath}' has no hunks. Add changed lines or remove the update.`,
      );
    }

    const applied = applyHunks(source.content.split("\n"), patch.hunks, source.relPath);
    if (!applied.ok) return applied;

    if (source !== target) {
      if (target.exists) {
        const err = verifyRead(target, "FILE_EXISTS");
        if (err) return err;
      }
      target.eol = source.eol;
      target.bom = source.bom;
      source.exists = false;
      source.content = "";
    }
    target.exists = true;
    target.regionBase = source.origContent;
    target.content = applied.lines.join("\n");
    target.verified = true;
    results.push({
      path: target.relPath,
      op: patch.op,
      hunks: patch.hunks.length,
      movedFrom: source !== target ? source.relPath : undefined,
      note: applied.fuzzy ? "applied with whitespace-insensitive match" : undefined,
    });
  }

  const changed = [...files.values()].filter(
    (vf) =>
      vf.exists !== vf.origExists ||
      (vf.exists && vf.content !== vf.origContent.replace(/\r\n/g, "\n")),
  );
  const diffs = changed
    .map((vf) => generateUnifiedDiff(vf.relPath, vf.origContent, vf.exists ? vf.content : ""))
    .filter(Boolean);
  const data = { files: results, diff: redactSecrets(diffs.join("\n\n")) };

  // read_file shows secrets as [REDACTED:...]: never write that placeholder back.
  for (const vf of changed) {
    if (vf.exists && introducesRedactionPlaceholder(vf.origContent, vf.content)) {
      return fail("REDACTED_PLACEHOLDER", REDACTED_WRITE_ERROR);
    }
  }

  if (input.dryRun) return { ok: true, data };

  // Stage every write as an fsynced temp file first; if any fails, nothing changes.
  const writes = changed.filter((vf) => vf.exists);
  const removals = changed.filter((vf) => !vf.exists);
  const prepared: PreparedWrite[] = [];
  try {
    for (const vf of writes) {
      prepared.push(
        vf.regionBase !== undefined
          ? await prepareAtomicWrite(
              vf.targetPath,
              restoreRegionEols(vf.regionBase, vf.content, vf.eol),
              { bom: vf.bom },
            )
          : await prepareAtomicWrite(vf.targetPath, vf.content, { eol: vf.eol, bom: vf.bom }),
      );
    }
  } catch (err) {
    await Promise.all(prepared.map((p) => p.discard().catch(() => undefined)));
    return fail("WRITE_FAILED", `WRITE_FAILED: ${(err as Error).message}. No files were changed.`);
  }

  // Commit: rename all temp files into place, then move removed files to trash.
  const done: string[] = [];
  try {
    for (const [i, p] of prepared.entries()) {
      await p.commit();
      done.push(writes[i]?.relPath ?? p.targetPath);
    }
    for (const vf of removals) {
      await moveToTrash(workspaceRoot, vf.targetPath);
      done.push(vf.relPath);
    }
  } catch (err) {
    await Promise.all(prepared.map((p) => p.discard().catch(() => undefined)));
    return fail(
      "WRITE_FAILED",
      `WRITE_FAILED: ${(err as Error).message}. Partially applied: ${done.join(", ") || "nothing"}.`,
    );
  }

  for (const vf of writes) {
    const buf = await fs.readFile(vf.targetPath);
    const stat = await fs.stat(vf.targetPath);
    tracker.record(vf.relPath, createHash("sha256").update(buf).digest("hex"), stat.mtimeMs);
  }
  for (const vf of removals) tracker.remove(vf.relPath);

  return { ok: true, data };
}
