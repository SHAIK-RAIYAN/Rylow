import type { Line, StyledSpan } from "../renderer/interface.js";
import type { Component, RenderCtx } from "./types.js";
import { lineWidth, truncateLine, withBg } from "./utils.js";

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
      rows.push({ kind: "meta", text: line });
      continue;
    }
    if (line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("*** ")) {
      inHunk = false;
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
      rows.push({ kind: "add", text: line, newNo });
      if (newNo !== undefined) newNo++;
      inHunk = true;
    } else if (line.startsWith("-")) {
      rows.push({ kind: "del", text: line, oldNo });
      if (oldNo !== undefined) oldNo++;
      inHunk = true;
    } else {
      rows.push({ kind: "ctx", text: line, oldNo, newNo });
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
  return parseDiff(diff).filter((r) => r.kind !== "meta").length;
}

/** The changed middle of a line pair: [common prefix, old middle, old suffix, new middle, new suffix]. */
function wordSplit(a: string, b: string): [string, string, string, string, string] {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return [
    a.slice(0, p),
    a.slice(p, a.length - s),
    a.slice(a.length - s),
    b.slice(p, b.length - s),
    b.slice(b.length - s),
  ];
}

/** The text spans of an added or removed row; a lone changed pair gets word highlighting. */
function changedBody(rows: DiffRow[], i: number): Line {
  const row = rows[i] as DiffRow;
  const isAdd = row.kind === "add";
  const base = isAdd ? "diff.add" : "diff.del";
  const prev = rows[i - 1];
  const next = rows[i + 1];
  let partner: DiffRow | undefined;
  if (isAdd) {
    if (prev?.kind === "del" && rows[i - 2]?.kind !== "del" && next?.kind !== "add") partner = prev;
  } else if (next?.kind === "add" && prev?.kind !== "del" && rows[i + 2]?.kind !== "add") {
    partner = next;
  }
  if (!partner) return [{ text: row.text, style: base }];
  const mine = row.text.slice(1);
  const theirs = partner.text.slice(1);
  const [pre, delMid, delPost, addMid, addPost] = wordSplit(
    isAdd ? theirs : mine,
    isAdd ? mine : theirs,
  );
  const mid = isAdd ? addMid : delMid;
  const post = isAdd ? addPost : delPost;
  return [
    { text: row.text.slice(0, 1) + pre, style: base },
    ...(mid ? [{ text: mid, style: `${base}.word` }] : []),
    ...(post ? [{ text: post, style: base }] : []),
  ];
}

export const diffViewComponent: Component<DiffViewProps> = {
  id: "diff-view",
  render(props: DiffViewProps, ctx: RenderCtx): Line[] {
    const allRows = parseDiff(props.diff).filter((r) => r.kind !== "meta");
    if (allRows.length === 0) return [];
    const indent = props.indent ?? [];
    const total = Math.max(10, props.width ?? Math.max(ctx.width, 20) - 1);
    const room = Math.max(1, total - lineWidth(indent));
    const max = props.maxLines ?? 12;
    const offset = Math.max(0, props.offset ?? 0);

    // Line-number gutter, only when the diff carries numbered hunks.
    const numbered = allRows.some((r) => r.oldNo !== undefined || r.newNo !== undefined);
    let digits = 1;
    for (const r of allRows) {
      digits = Math.max(digits, String(r.oldNo ?? 0).length, String(r.newNo ?? 0).length);
    }
    const gutterOf = (r: DiffRow): StyledSpan[] => {
      if (!numbered) return [];
      const o =
        r.kind === "add" || r.kind === "hunk" || r.kind === "note" ? "" : String(r.oldNo ?? "");
      const n =
        r.kind === "del" || r.kind === "hunk" || r.kind === "note" ? "" : String(r.newNo ?? "");
      return [{ text: `${o.padStart(digits)} ${n.padStart(digits)} `, style: "diff.lineNumber" }];
    };

    const start = Math.min(offset, Math.max(0, allRows.length - 1));
    const shown = allRows.slice(start, start + max);
    const hidden = Math.max(0, allRows.length - start - shown.length);
    const out: Line[] = [];

    for (let i = 0; i < shown.length; i++) {
      const row = shown[i] as DiffRow;
      const gutter = gutterOf(row);
      const textRoom = Math.max(1, room - lineWidth(gutter));
      let body: Line;
      if (row.kind === "hunk") body = [{ text: row.text, style: "diff.hunk" }];
      else if (row.kind === "note") body = [{ text: row.text, style: "text.subtle" }];
      else if (row.kind === "ctx") body = [{ text: row.text, style: "diff.context" }];
      else body = changedBody(shown, i);

      const content = [...gutter, ...truncateLine(body, textRoom)];
      if (row.kind === "add" || row.kind === "del") {
        // The row's background runs to the right edge of the available width.
        const bg = row.kind === "add" ? "diff.add.bg" : "diff.del.bg";
        out.push([...indent, ...withBg(content, bg, room)]);
      } else {
        out.push([...indent, ...content]);
      }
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
