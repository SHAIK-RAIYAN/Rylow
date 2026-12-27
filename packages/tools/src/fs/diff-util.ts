/**
 * Utility functions for EOL detection, UTF-8 BOM, and unified diff generation.
 */

export function detectEol(content: string): "\r\n" | "\n" {
  const crlfCount = (content.match(/\r\n/g) || []).length;
  const lfCount = (content.match(/\n/g) || []).length - crlfCount;
  return crlfCount > lfCount ? "\r\n" : "\n";
}

export function hasUtf8Bom(buf: Buffer): boolean {
  return buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
}

export function stripUtf8Bom(buf: Buffer): { hasBom: boolean; content: string } {
  if (hasUtf8Bom(buf)) {
    return {
      hasBom: true,
      content: buf.subarray(3).toString("utf8"),
    };
  }
  return {
    hasBom: false,
    content: buf.toString("utf8"),
  };
}

export function applyEol(text: string, eol: "\r\n" | "\n"): string {
  const normalized = text.replace(/\r\n/g, "\n");
  if (eol === "\r\n") {
    return normalized.replace(/\n/g, "\r\n");
  }
  return normalized;
}

/**
 * Checks if a buffer is binary (contains null bytes in the first 8000 bytes).
 */
export function isBinaryBuffer(buf: Buffer): boolean {
  const checkLen = Math.min(buf.length, 8000);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function computeDiffStat(
  oldStr: string,
  newStr: string,
): { added: number; removed: number } {
  const oldLines = oldStr.replace(/\r\n/g, "\n").split("\n");
  const newLines = newStr.replace(/\r\n/g, "\n").split("\n");

  const oldSet = new Map<string, number>();
  for (const l of oldLines) {
    oldSet.set(l, (oldSet.get(l) ?? 0) + 1);
  }

  let added = 0;
  for (const l of newLines) {
    const cur = oldSet.get(l) ?? 0;
    if (cur > 0) {
      oldSet.set(l, cur - 1);
    } else {
      added += 1;
    }
  }

  let removed = 0;
  for (const count of oldSet.values()) {
    removed += count;
  }

  return { added, removed };
}

export interface LineEdit {
  kind: " " | "-" | "+";
  line: string;
}

/** Above this edit distance the middle section is shown as a plain replace. */
const MAX_EDIT_DISTANCE = 2000;

/** Myers O(ND) shortest edit script between two line arrays. */
function myersDiff(a: string[], b: string[]): LineEdit[] {
  const n = a.length;
  const m = b.length;
  const replaceAll = (): LineEdit[] => [
    ...a.map((line) => ({ kind: "-" as const, line })),
    ...b.map((line) => ({ kind: "+" as const, line })),
  ];
  if (n === 0 || m === 0) return replaceAll();

  const max = n + m;
  const offset = max;
  const v = new Int32Array(2 * max + 2);
  // trace[d] = v before round d, windowed to diagonals -d..d (O(D^2) memory).
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= Math.min(max, MAX_EDIT_DISTANCE) && found < 0; d++) {
    trace.push(v.slice(offset - d, offset + d + 1));
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && (v[offset + k - 1] ?? 0) < (v[offset + k + 1] ?? 0));
      let x = down ? (v[offset + k + 1] ?? 0) : (v[offset + k - 1] ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return replaceAll();

  const edits: LineEdit[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const vd = trace[d] as Int32Array;
    const at = (k: number) => vd[k + d] ?? 0;
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      edits.push({ kind: " ", line: a[x - 1] ?? "" });
      x--;
      y--;
    }
    if (x === prevX) {
      edits.push({ kind: "+", line: b[y - 1] ?? "" });
      y--;
    } else {
      edits.push({ kind: "-", line: a[x - 1] ?? "" });
      x--;
    }
  }
  while (x > 0 && y > 0) {
    edits.push({ kind: " ", line: a[x - 1] ?? "" });
    x--;
    y--;
  }
  return edits.reverse();
}

/** Line diff: common prefix/suffix are trimmed before running Myers on the middle. */
export function diffLines(a: string[], b: string[]): LineEdit[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const same = (line: string): LineEdit => ({ kind: " ", line });
  return [
    ...a.slice(0, start).map(same),
    ...myersDiff(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map(same),
  ];
}

const DIFF_CONTEXT = 3;
const DIFF_MAX_BODY_LINES = 200;

/**
 * Generates a unified diff (3 context lines per hunk) between oldStr and newStr.
 * Output is capped at ~200 body lines with a "… N more lines" marker.
 */
/** Tags a last line with no newline after it; shown as git does ("\ No newline at end of file"). */
const NO_EOL = "\u0000no-eol";

/**
 * Splits text into lines. A trailing newline ends the last line; it does not
 * start an empty one (a 4-line file is 4 lines, not 5). A last line with no
 * newline after it is tagged, so a newline-only change still shows up.
 */
function toDiffLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  else lines[lines.length - 1] = `${lines[lines.length - 1]}${NO_EOL}`;
  return lines;
}

export function generateUnifiedDiff(filePath: string, oldStr: string, newStr: string): string {
  const normOld = oldStr.replace(/\r\n/g, "\n");
  const normNew = newStr.replace(/\r\n/g, "\n");
  if (normOld === normNew) return "";

  const edits = diffLines(toDiffLines(normOld), toDiffLines(normNew));

  // Group changed edit indices into hunks whose context windows touch.
  const groups: Array<[number, number]> = [];
  for (let i = 0; i < edits.length; i++) {
    if (edits[i]?.kind === " ") continue;
    const last = groups[groups.length - 1];
    if (last && i - last[1] <= 2 * DIFF_CONTEXT) last[1] = i;
    else groups.push([i, i]);
  }

  // oldBefore[i]/newBefore[i] = old/new lines consumed before edit i.
  const oldBefore = [0];
  const newBefore = [0];
  for (const e of edits) {
    oldBefore.push((oldBefore[oldBefore.length - 1] ?? 0) + (e.kind !== "+" ? 1 : 0));
    newBefore.push((newBefore[newBefore.length - 1] ?? 0) + (e.kind !== "-" ? 1 : 0));
  }

  const out = [`--- a/${filePath}`, `+++ b/${filePath}`];
  let bodyLines = 0;
  let omitted = 0;
  for (const [s, e] of groups) {
    const hs = Math.max(0, s - DIFF_CONTEXT);
    const he = Math.min(edits.length - 1, e + DIFF_CONTEXT);
    const oldCount = (oldBefore[he + 1] ?? 0) - (oldBefore[hs] ?? 0);
    const newCount = (newBefore[he + 1] ?? 0) - (newBefore[hs] ?? 0);
    const oldStart = (oldBefore[hs] ?? 0) + (oldCount > 0 ? 1 : 0);
    const newStart = (newBefore[hs] ?? 0) + (newCount > 0 ? 1 : 0);
    const hunk = [`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`];
    for (let i = hs; i <= he; i++) {
      const edit = edits[i];
      if (!edit) continue;
      if (edit.line.endsWith(NO_EOL)) {
        const text = edit.line.slice(0, -NO_EOL.length);
        hunk.push(`${edit.kind}${text}`, "\\ No newline at end of file");
      } else {
        hunk.push(`${edit.kind}${edit.line}`);
      }
    }
    if (bodyLines >= DIFF_MAX_BODY_LINES) {
      omitted += hunk.length;
      continue;
    }
    const room = DIFF_MAX_BODY_LINES - bodyLines;
    out.push(...hunk.slice(0, room));
    omitted += Math.max(0, hunk.length - room);
    bodyLines += Math.min(room, hunk.length);
  }
  if (omitted > 0) out.push(`… ${omitted} more lines`);
  return out.join("\n");
}

function bigrams(s: string): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/** Dice similarity (0..1) of two lines, ignoring surrounding whitespace. */
export function lineSimilarity(a: string, b: string): number {
  const x = a.trim();
  const y = b.trim();
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const gx = bigrams(x);
  const gy = bigrams(y);
  let overlap = 0;
  for (const [g, n] of gx) overlap += Math.min(n, gy.get(g) ?? 0);
  return (2 * overlap) / (x.length - 1 + (y.length - 1));
}

/** Index of the line most similar to `target` (or -1 when nothing is similar at all). */
export function findClosestLine(lines: string[], target: string): number {
  let best = -1;
  let bestScore = 0;
  for (let i = 0; i < lines.length; i++) {
    const score = lineSimilarity(lines[i] ?? "", target);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/**
 * Decodes a file for editing. Only UTF-8 (with or without BOM) round-trips safely here:
 * UTF-16 and invalid UTF-8 would be corrupted by a decode, edit and re-encode cycle.
 */
export function decodeForEdit(
  buf: Buffer,
): { ok: true; hasBom: boolean; content: string } | { ok: false; encoding: string } {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe)
    return { ok: false, encoding: "UTF-16LE" };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff)
    return { ok: false, encoding: "UTF-16BE" };
  const hasBom = hasUtf8Bom(buf);
  try {
    const content = new TextDecoder("utf-8", { fatal: true }).decode(
      hasBom ? buf.subarray(3) : buf,
    );
    return { ok: true, hasBom, content };
  } catch {
    return { ok: false, encoding: "non-UTF-8 (for example Latin-1)" };
  }
}

export function encodingError(relPath: string, encoding: string): string {
  return `ENCODING_UNSUPPORTED: '${relPath}' is ${encoding}. Rylow edits UTF-8 files only; re-encoding it would corrupt it. Convert it to UTF-8 first.`;
}

const REDACTION_MARK = "[REDACTED:";

function countMarks(s: string): number {
  let n = 0;
  for (let i = s.indexOf(REDACTION_MARK); i !== -1; i = s.indexOf(REDACTION_MARK, i + 1)) n++;
  return n;
}

/**
 * read_file shows secrets as [REDACTED:...]. Writing that placeholder back would replace the
 * real value. True when `after` holds more placeholders than `before`.
 */
export function introducesRedactionPlaceholder(before: string, after: string): boolean {
  return countMarks(after) > countMarks(before);
}

export const REDACTED_WRITE_ERROR =
  "REDACTED_PLACEHOLDER: the new content contains a [REDACTED:...] placeholder shown by read_file. The real value is hidden from you; writing it would destroy the secret. Edit only lines that have no placeholder (edit_file), or ask the user to change the value.";

/**
 * Re-applies line endings after an edit so untouched lines keep their own ending:
 * lines before and after the changed region keep the original EOL, changed lines take
 * `dominant`. `newLF` is the edited text with LF only.
 */
export function restoreRegionEols(
  originalRaw: string,
  newLF: string,
  dominant: "\r\n" | "\n",
): string {
  const origParts = originalRaw.split("\n");
  const eols = origParts.map((p) => (p.endsWith("\r") ? "\r\n" : "\n"));
  const origText = origParts.map((p) => (p.endsWith("\r") ? p.slice(0, -1) : p));
  const newParts = newLF.split("\n");
  const m = origParts.length;
  const n = newParts.length;

  let prefix = 0;
  while (prefix < Math.min(m, n) - 1 && origText[prefix] === newParts[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < Math.min(m, n) - prefix - 1 &&
    origText[m - 1 - suffix] === newParts[n - 1 - suffix]
  )
    suffix++;

  let out = "";
  for (let k = 0; k < n; k++) {
    out += newParts[k];
    if (k === n - 1) break;
    if (k < prefix) out += eols[k];
    else if (k >= n - 1 - suffix) out += eols[m - (n - k)] ?? dominant;
    else out += dominant;
  }
  return out;
}
