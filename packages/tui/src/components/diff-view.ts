import { diffWordsWithSpace } from "diff";
import type { Line, StyledSpan } from "../renderer/interface.js";
import { highlightLine, languageForPath } from "./highlight.js";
import type { Component, RenderCtx } from "./types.js";
import { lineWidth, truncateLine } from "./utils.js";

export interface DiffViewProps {
  /** Unified diff text (or an apply_patch envelope). */
  diff: string;
  /** Show at most this many rows, then "… K more lines" (default 12). */
  maxLines?: number | undefined;
  /** When rows are hidden the last row reads "… +N lines <hint>", e.g. "(ctrl+o to expand)". */
  hint?: string | undefined;
  /** Skip this many rows first (scrolling in the approval card). */
  offset?: number | undefined;
  /** Prefix for every row (indent and gutter bar). */
  indent?: StyledSpan[] | undefined;
  /** Columns each row may use including the indent (default: ctx.width - 1). */
  width?: number | undefined;
}

export interface DiffStats {
  added: number;
  removed: number;
}

type RowKind = "add" | "del" | "ctx" | "hunk" | "meta" | "note";

export interface DiffRow {
  kind: RowKind;
  text: string;
  oldNo?: number | undefined;
  newNo?: number | undefined;
  /** Language of the file this row belongs to (from the diff headers), for highlighting. */
  lang?: string | undefined;
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function isFileHeader(line: string): boolean {
  return line.startsWith("+++ ") || line.startsWith("--- ") || line === "+++" || line === "---";
}

/**
 * Parses a unified diff into rows with old/new line numbers. The `---` / `+++`
 * file header lines are metadata: they are neither added nor removed lines.
 */
export function parseDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldNo: number | undefined;
  let newNo: number | undefined;
  let inHunk = false;
  let lang: string | undefined;
  const source = diff.split("\n");
  // A diff ends with a newline: that is not a blank context row.
  while (source.length > 0 && source[source.length - 1]?.replace(/\r$/, "") === "") source.pop();
  for (const raw of source) {
    const line = raw.replace(/\r$/, "");
    if (line === "" && !inHunk) continue;
    const hunk = HUNK_RE.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      rows.push({ kind: "hunk", text: line });
      continue;
    }
    // Headers only count before the first hunk of a file section; inside a
    // hunk "--- x" is a removed line "-- x".
    if (!inHunk && isFileHeader(line)) {
      lang = languageForPath(line.slice(4).trim().split("\t")[0]) ?? lang;
      rows.push({ kind: "meta", text: line });
      continue;
    }
    if (line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("*** ")) {
      inHunk = false;
      if (line.startsWith("diff ")) lang = undefined;
      const fileLine = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line);
      if (fileLine) lang = languageForPath(fileLine[1]);
      rows.push({ kind: line.startsWith("*** ") ? "hunk" : "meta", text: line });
      continue;
    }
    // "\ No newline at end of file" annotates the line above; it is not a line.
    if (line.startsWith("\\")) {
      rows.push({ kind: "note", text: line });
      continue;
    }
    if (line.startsWith("…")) {
      rows.push({ kind: "note", text: line });
      continue;
    }
    if (line.startsWith("@@")) {
      inHunk = true;
      rows.push({ kind: "hunk", text: line });
      continue;
    }
    if (line.startsWith("+")) {
      rows.push({ kind: "add", text: line, newNo, lang });
      if (newNo !== undefined) newNo++;
      inHunk = true;
    } else if (line.startsWith("-")) {
      rows.push({ kind: "del", text: line, oldNo, lang });
      if (oldNo !== undefined) oldNo++;
      inHunk = true;
    } else {
      rows.push({ kind: "ctx", text: line, oldNo, newNo, lang });
      if (oldNo !== undefined) oldNo++;
      if (newNo !== undefined) newNo++;
    }
  }
  return rows;
}

/** Added and removed line counts, not counting the `---` / `+++` header lines. */
export function diffStats(diff: string): DiffStats {
  let added = 0;
  let removed = 0;
  for (const row of parseDiff(diff)) {
    if (row.kind === "add") added++;
    else if (row.kind === "del") removed++;
  }
  return { added, removed };
}

/** Total rows a diff renders to before truncation (for scrolling). */
export function diffRowCount(diff: string): number {
  return visibleRows(diff).length;
}

/** The rows a diff draws: no file-header metadata, and no separator before the first hunk. */
function visibleRows(diff: string): DiffRow[] {
  const rows = parseDiff(diff).filter((r) => r.kind !== "meta");
  while (rows[0] && isSeparator(rows[0])) rows.shift();
  return rows;
}

/** A "@@ … @@" hunk header: drawn as a "⋮" between hunks. */
function isSeparator(r: DiffRow): boolean {
  return r.kind === "hunk" && r.text.startsWith("@@");
}

interface Seg {
  text: string;
  /** Changed words inside a paired add/del row. */
  mark: boolean;
}

/** Rows longer than this skip the word diff (it would cost more than it shows). */
const WORD_DIFF_MAX_CHARS = 1200;
/** Syntax highlighting is skipped for a view with more rows than this. */
const SYNTAX_MAX_ROWS = 600;

/**
 * Pairs the removed and added rows of each change block (k removed rows then m
 * added rows pair up in order). Returns each row's partner index, if any.
 */
function pairRows(rows: DiffRow[]): Map<number, number> {
  const partner = new Map<number, number>();
  let i = 0;
  while (i < rows.length) {
    if (rows[i]?.kind !== "del") {
      i++;
      continue;
    }
    const delStart = i;
    while (rows[i]?.kind === "del") i++;
    const addStart = i;
    while (rows[i]?.kind === "add") i++;
    const pairs = Math.min(addStart - delStart, i - addStart);
    for (let k = 0; k < pairs; k++) {
      partner.set(delStart + k, addStart + k);
      partner.set(addStart + k, delStart + k);
    }
  }
  return partner;
}

/** The text of a row as segments; for a paired row the changed words are marked. */
function segments(row: DiffRow, other: DiffRow | undefined): Seg[] {
  const body = row.text.slice(1);
  if (!other || body.length > WORD_DIFF_MAX_CHARS || other.text.length > WORD_DIFF_MAX_CHARS) {
    return [{ text: body, mark: false }];
  }
  const isAdd = row.kind === "add";
  const theirs = other.text.slice(1);
  const parts = diffWordsWithSpace(isAdd ? theirs : body, isAdd ? body : theirs);
  let same = 0;
  for (const p of parts) if (!p.added && !p.removed) same += p.value.length;
  const longest = Math.max(body.length, theirs.length, 1);
  // Two unrelated lines would light up entirely: keep the plain row tint then.
  if (same / longest < 0.3) return [{ text: body, mark: false }];
  const segs: Seg[] = [];
  for (const p of parts) {
    if (isAdd ? p.removed : p.added) continue;
    const mark = isAdd ? Boolean(p.added) : Boolean(p.removed);
    const last = segs[segs.length - 1];
    if (last && last.mark === mark) last.text += p.value;
    else segs.push({ text: p.value, mark });
  }
  return segs.length > 0 ? segs : [{ text: body, mark: false }];
}

/** Styled spans of one row's content (sign excluded): syntax colors plus word marks. */
function contentSpans(row: DiffRow, segs: Seg[], syntax: boolean, wordBg: boolean): StyledSpan[] {
  const kind = row.kind === "add" ? "diff.add" : row.kind === "del" ? "diff.del" : "diff.context";
  const text = segs.map((s) => s.text).join("");
  const code = syntax && row.lang ? highlightLine(text, row.lang) : [];
  // With syntax colors the unstyled text is plain; without, the row's own color.
  const plain = code.length > 0 ? "text" : kind;
  const out: StyledSpan[] = [];
  const push = (t: string, fg: string | undefined, mark: boolean) => {
    if (!t) return;
    let style = fg ?? plain;
    if (mark) {
      style = fg ?? (code.length > 0 ? "text" : `${kind}.word`);
      if (wordBg) style = `${style}+${kind}.word.bg`;
    }
    const last = out[out.length - 1];
    if (last && last.style === style) last.text += t;
    else out.push({ text: t, style });
  };
  // Walk the syntax spans and the mark segments together by character offset.
  const marks: [number, number, boolean][] = [];
  let at = 0;
  for (const s of segs) {
    marks.push([at, at + s.text.length, s.mark]);
    at += s.text.length;
  }
  const fgSpans: [number, number, string | undefined][] = [];
  let p = 0;
  for (const sp of code) {
    fgSpans.push([p, p + sp.text.length, sp.style]);
    p += sp.text.length;
  }
  if (p < text.length) fgSpans.push([p, text.length, undefined]);
  let mi = 0;
  for (const [a, b, fg] of fgSpans) {
    let pos = a;
    while (pos < b) {
      while (mi < marks.length && (marks[mi] as [number, number, boolean])[1] <= pos) mi++;
      const m = marks[mi];
      const end = m ? Math.min(b, m[1]) : b;
      push(text.slice(pos, end), fg, m?.[2] ?? false);
      pos = end;
    }
  }
  return out;
}

export const diffViewComponent: Component<DiffViewProps> = {
  id: "diff-view",
  render(props: DiffViewProps, ctx: RenderCtx): Line[] {
    const allRows = visibleRows(props.diff);
    if (allRows.length === 0) return [];
    const indent = props.indent ?? [];
    const total = Math.max(10, props.width ?? Math.max(ctx.width, 20) - 1);
    const room = Math.max(1, total - lineWidth(indent));
    const max = props.maxLines ?? 12;
    const offset = Math.max(0, props.offset ?? 0);
    const ascii = (ctx.caps?.unicode ?? "full") !== "full";
    const depth = ctx.caps?.colorDepth ?? 24;
    const syntax = depth >= 8 && allRows.length <= SYNTAX_MAX_ROWS;

    // Line-number gutter, only when the diff carries numbered hunks.
    const numbered = allRows.some((r) => r.oldNo !== undefined || r.newNo !== undefined);
    let digits = 1;
    for (const r of allRows) {
      digits = Math.max(digits, String(r.oldNo ?? 0).length, String(r.newNo ?? 0).length);
    }
    const gutterW = numbered ? digits * 2 + 2 : 0;
    const gutterOf = (r: DiffRow): string => {
      if (!numbered) return "";
      const o = r.kind === "add" ? "" : String(r.oldNo ?? "");
      const n = r.kind === "del" ? "" : String(r.newNo ?? "");
      return `${o.padStart(digits)} ${n.padStart(digits)} `;
    };

    const start = Math.min(offset, Math.max(0, allRows.length - 1));
    const shown = allRows.slice(start, start + max);
    const hidden = Math.max(0, allRows.length - start - shown.length);
    const partner = pairRows(allRows);
    const out: Line[] = [];

    for (let i = 0; i < shown.length; i++) {
      const row = shown[i] as DiffRow;
      if (isSeparator(row)) {
        // "⋮" under the line numbers marks the lines skipped between hunks.
        const pad = " ".repeat(Math.max(0, gutterW - 2));
        out.push([...indent, { text: `${pad}${ascii ? ":" : "⋮"}`, style: "diff.lineNumber" }]);
        continue;
      }
      if (row.kind === "hunk") {
        // A file heading ("*** Update File: x").
        out.push([...indent, ...truncateLine([{ text: row.text, style: "diff.hunk" }], room)]);
        continue;
      }
      if (row.kind === "note") {
        out.push([...indent, ...truncateLine([{ text: row.text, style: "text.subtle" }], room)]);
        continue;
      }
      const tint =
        row.kind === "add" ? "diff.add.bg" : row.kind === "del" ? "diff.del.bg" : undefined;
      const sign = row.kind === "add" ? "+" : row.kind === "del" ? "-" : " ";
      const pIdx = partner.get(start + i);
      const other = pIdx === undefined ? undefined : allRows[pIdx];
      const segs: Seg[] =
        row.kind === "ctx" ? [{ text: row.text.slice(1), mark: false }] : segments(row, other);
      const body = contentSpans(row, segs, syntax, true);
      const head: StyledSpan[] = [];
      if (numbered) head.push({ text: gutterOf(row), style: "diff.lineNumber" });
      head.push({
        text: `${sign} `,
        style: row.kind === "add" ? "diff.add" : row.kind === "del" ? "diff.del" : "diff.context",
      });
      let content: Line = [...head, ...truncateLine(body, Math.max(1, room - lineWidth(head)))];
      if (tint) {
        // The row tint runs to the right edge; a changed word sits on the stronger tint.
        const pad = room - lineWidth(content);
        content = content.map((s) =>
          s.style?.includes(".word.bg")
            ? s
            : { ...s, style: s.style ? `${s.style}+${tint}` : tint },
        );
        if (pad > 0) content.push({ text: " ".repeat(pad), style: tint });
      }
      out.push([...indent, ...content]);
    }

    if (hidden > 0) {
      out.push([
        ...indent,
        {
          text: props.hint
            ? `… +${hidden} ${hidden === 1 ? "line" : "lines"} ${props.hint}`
            : `… ${hidden} more ${hidden === 1 ? "line" : "lines"}`,
          style: "text.subtle",
        },
      ]);
    }
    return out;
  },
};
