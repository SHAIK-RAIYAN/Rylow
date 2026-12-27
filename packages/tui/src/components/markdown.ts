import { marked, type Token, type Tokens } from "marked";
import type { Line, StyledSpan } from "../renderer/interface.js";
import { highlightCode, normalizeLanguage } from "./highlight.js";
import type { RenderCtx } from "./types.js";
import {
  getGraphemes,
  graphemeWidth,
  hardWrapLine,
  lineWidth,
  stringWidth,
  TAB_WIDTH,
  truncateLine,
  withBg,
} from "./utils.js";

/**
 * Parses a single line of inline markdown (bold, italic, code spans) into
 * StyledSpans. It is a small standalone helper; `renderMarkdown` uses
 * marked's lexer instead.
 */
export function parseInlineMarkdown(text: string): StyledSpan[] {
  const spans: StyledSpan[] = [];
  let i = 0;

  while (i < text.length) {
    // 1. Inline code: `code`
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end !== -1) {
        spans.push({
          text: text.slice(i + 1, end),
          style: "md.code",
        });
        i = end + 1;
        continue;
      }
    }

    // 2. Bold: **text**
    if (text.startsWith("**", i)) {
      const end = text.indexOf("**", i + 2);
      if (end !== -1) {
        spans.push({
          text: text.slice(i + 2, end),
          style: "md.bold",
        });
        i = end + 2;
        continue;
      }
    }

    // 3. Italic: *text*
    if (text[i] === "*" && !text.startsWith("**", i)) {
      const end = text.indexOf("*", i + 1);
      if (end !== -1) {
        spans.push({
          text: text.slice(i + 1, end),
          style: "md.italic",
        });
        i = end + 1;
        continue;
      }
    }

    // Plain text chunk
    let nextSpecial = text.length;
    for (const marker of ["`", "**", "*"]) {
      const idx = text.indexOf(marker, i);
      if (idx !== -1 && idx < nextSpecial) {
        nextSpecial = idx;
      }
    }

    // The current character is a marker with no closing pair (e.g. a lone
    // `*` or backtick). Emit it literally and advance, otherwise the loop
    // would push an empty span and never move `i` (infinite loop).
    if (nextSpecial === i) {
      spans.push({ text: text.charAt(i) });
      i++;
      continue;
    }

    spans.push({
      text: text.slice(i, nextSpecial),
    });
    i = nextSpecial;
  }

  return spans.filter((s) => s.text.length > 0);
}

// ---------------------------------------------------------------------------
// Block renderer on top of marked's lexer
// ---------------------------------------------------------------------------

const DEFAULT_WIDTH = 80;
/** Prose (paragraphs, lists, quotes) never runs wider than this; code and tables may. */
export const PROSE_MAX_WIDTH = 100;

interface Env {
  hyperlinks: boolean;
  ascii: boolean;
}

interface BlockCtx {
  /** Columns available to this block (indent already removed). */
  width: number;
  /** Columns available to running text in this block (<= width). */
  prose: number;
  /** Style every inline run starts from (e.g. "md.quote" inside a block quote). */
  base?: string | undefined;
  /** List nesting depth (0 = top level). */
  depth: number;
  env: Env;
}

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
};

function decodeEntities(text: string): string {
  return text.includes("&")
    ? text.replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => ENTITIES[m] ?? m)
    : text;
}

const BR_TAG_RE = /^<br\s*\/?>$/i;
const TAG_RE_SOURCE = String.raw`<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>`;
const HTML_TAG_RE = new RegExp(`${TAG_RE_SOURCE}|<!--[\\s\\S]*?-->`, "g");
const HTML_TAG_ONLY_RE = new RegExp(TAG_RE_SOURCE, "g");

/**
 * Removes HTML tags and comments. Past the last "-->" no comment can close,
 * so that part is stripped of tags only: an unclosed "<!--" would otherwise
 * scan to the end of the text, and many of them made this quadratic. No match
 * crosses the cut (it ends on a ">"), so the result is the same.
 */
function stripHtmlTags(html: string): string {
  const close = html.lastIndexOf("-->");
  if (close === -1) return html.replace(HTML_TAG_ONLY_RE, "");
  const cut = close + 3;
  return (
    html.slice(0, cut).replace(HTML_TAG_RE, "") + html.slice(cut).replace(HTML_TAG_ONLY_RE, "")
  );
}

/**
 * Inline HTML becomes plain text: a lone tag (<b>, </kbd>, <span class="x">)
 * is dropped and its inner text, which arrives as its own token, is kept. A
 * "<" that does not start a tag stays as typed.
 */
function inlineHtmlText(html: string): string {
  return decodeEntities(stripHtmlTags(html));
}

/** Style of an inline run nested in `base`: later tokens win where they overlap. */
function mix(base: string | undefined, token: string): string {
  return base ? `${base}+${token}` : token;
}

/** File paths ("src/a.ts", "./x/y.json:12:3", "a.ts:42") in running text. */
const PATH_RE =
  /(?<![\w/.@:-])(?:(?:\.{1,2}\/|\/)?(?:[\w@.-]+\/)+[\w@.-]+\.[A-Za-z][A-Za-z0-9]{0,7}(?::\d+(?::\d+)?)?|[\w@-][\w@.-]*\.[A-Za-z]{1,5}:\d+(?::\d+)?)(?![\w/])/g;

/** Splits plain text into runs, styling file paths as paths. */
function textRuns(text: string, base: string | undefined): StyledSpan[] {
  if (!text.includes(".")) return [base ? { text, style: base } : { text }];
  const out: StyledSpan[] = [];
  let at = 0;
  PATH_RE.lastIndex = 0;
  for (let m = PATH_RE.exec(text); m; m = PATH_RE.exec(text)) {
    if (m.index > at) {
      const plain = text.slice(at, m.index);
      out.push(base ? { text: plain, style: base } : { text: plain });
    }
    out.push({ text: m[0], style: mix(base, "md.path") });
    at = m.index + m[0].length;
  }
  if (at === 0) return [base ? { text, style: base } : { text }];
  if (at < text.length) {
    const rest = text.slice(at);
    out.push(base ? { text: rest, style: base } : { text: rest });
  }
  return out;
}

const SAFE_LINK_RE = /^(?:https?:|mailto:|file:)/i;

/**
 * Flattens inline tokens into styled runs. A run whose text is "\n" is a hard
 * line break.
 */
function inlineRuns(tokens: Token[] | undefined, base: string | undefined, env: Env): StyledSpan[] {
  const out: StyledSpan[] = [];
  const add = (text: string, style: string | undefined) => {
    if (!text) return;
    out.push(style ? { text, style } : { text });
  };
  for (const tok of tokens ?? []) {
    switch (tok.type) {
      case "strong":
        out.push(...inlineRuns((tok as Tokens.Strong).tokens, mix(base, "md.bold"), env));
        break;
      case "em":
        out.push(...inlineRuns((tok as Tokens.Em).tokens, mix(base, "md.italic"), env));
        break;
      case "del":
        out.push(...inlineRuns((tok as Tokens.Del).tokens, mix(base, "md.strike"), env));
        break;
      case "codespan":
        add(
          decodeEntities((tok as Tokens.Codespan).text),
          mix(mix(base, "md.code"), "md.codeBlock.bg"),
        );
        break;
      case "br":
        out.push({ text: "\n" });
        break;
      case "checkbox":
        // The list renderer draws the box itself; a loose item keeps the token
        // inside its paragraph, where it would print a second box.
        break;
      case "html":
      case "tag": {
        const html = (tok as Tokens.HTML | Tokens.Tag).text ?? "";
        if (BR_TAG_RE.test(html.trim())) out.push({ text: "\n" });
        else add(inlineHtmlText(html), base);
        break;
      }
      case "link": {
        const link = tok as Tokens.Link;
        const inner = inlineRuns(link.tokens, mix(base, "md.link"), env);
        const label = inner.map((r) => r.text).join("");
        const href = link.href ?? "";
        if (env.hyperlinks && SAFE_LINK_RE.test(href)) {
          // The terminal shows the text as a link: the URL needs no second copy.
          for (const run of inner) out.push({ ...run, link: href });
        } else {
          out.push(...inner);
          // The URL is shown (muted) only when it says something the text does not.
          if (href && href !== label && href !== `mailto:${label}`) {
            add(` (${href})`, mix(base, "text.subtle"));
          }
        }
        break;
      }
      case "image": {
        const img = tok as Tokens.Image;
        add(`[image: ${img.text || img.href}]`, mix(base, "text.subtle"));
        break;
      }
      case "escape":
      case "text": {
        const t = tok as Tokens.Text | Tokens.Escape;
        if ("tokens" in t && t.tokens && t.tokens.length > 0) {
          out.push(...inlineRuns(t.tokens, base, env));
        } else {
          out.push(...textRuns(decodeEntities(t.text), base));
        }
        break;
      }
      default: {
        const raw = (tok as { text?: string; raw?: string }).text ?? (tok as { raw?: string }).raw;
        add(decodeEntities(raw ?? ""), base);
      }
    }
  }
  return out;
}

/** Greedy word wrap of styled runs to `width` columns. Words never split across lines unless longer than the line. */
export function wrapRuns(runs: StyledSpan[], width: number): Line[] {
  const max = Math.max(1, width);
  const lines: Line[] = [];
  let cur: Line = [];
  let curW = 0;
  let pendingSpace: StyledSpan | null = null;
  let word: StyledSpan[] = [];

  const newLine = () => {
    lines.push(cur);
    cur = [];
    curW = 0;
    pendingSpace = null;
  };
  const append = (span: StyledSpan) => {
    const last = cur[cur.length - 1];
    if (last && last.style === span.style && last.link === span.link) last.text += span.text;
    else cur.push({ ...span });
  };
  const placeWord = () => {
    if (word.length === 0) return;
    const w = word.reduce((sum, s) => sum + stringWidth(s.text), 0);
    const gap = pendingSpace && curW > 0 ? 1 : 0;
    if (curW + gap + w <= max) {
      if (gap && pendingSpace) append(pendingSpace);
      curW += gap;
      for (const s of word) append(s);
      curW += w;
    } else if (w <= max) {
      if (curW > 0) newLine();
      for (const s of word) append(s);
      curW = w;
    } else {
      // A word longer than the line (URL, path): break it between graphemes.
      if (curW > 0) {
        if (gap && curW + 1 < max && pendingSpace) {
          append(pendingSpace);
          curW += 1;
        } else {
          newLine();
        }
      }
      for (const s of word) {
        let chunk = "";
        for (const g of getGraphemes(s.text)) {
          const gw = graphemeWidth(g);
          // A grapheme wider than the whole line (CJK at width 1) still goes
          // on the current row when it is empty, never after a blank row.
          if (curW + gw > max && curW > 0) {
            if (chunk) append({ ...s, text: chunk });
            chunk = "";
            newLine();
          }
          chunk += g;
          curW += gw;
        }
        if (chunk) append({ ...s, text: chunk });
      }
    }
    word = [];
    pendingSpace = null;
  };

  for (const run of runs) {
    if (run.text === "\n") {
      placeWord();
      newLine();
      continue;
    }
    for (const part of run.text.split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        placeWord();
        pendingSpace = { ...run, text: " " };
      } else {
        word.push({ ...run, text: part });
      }
    }
  }
  placeWord();
  if (cur.length > 0 || lines.length === 0) lines.push(cur);
  return lines;
}

/** Adds a prefix to the first line and another to the rest (hanging indent, quote bars). */
function prefixLines(lines: Line[], first: StyledSpan[], rest: StyledSpan[]): Line[] {
  return lines.map((line, i) =>
    line.length === 0 && i > 0 ? [] : [...(i === 0 ? first : rest), ...line],
  );
}

/** H1 accent, H2 bold, H3 bold dim, deeper levels bold. */
function headingStyle(depth: number): string {
  if (depth === 1) return "accent";
  if (depth === 3) return "md.bold+text.muted";
  return "md.bold";
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

const TABLE_GAP = 2;
const TABLE_MIN_COL = 3;
const TABLE_MIN_WORD_CAP = 10;

function padCell(line: Line, width: number, align: "left" | "right" | "center" | null): Line {
  const gap = Math.max(0, width - lineWidth(line));
  if (align === "right") return [{ text: " ".repeat(gap) }, ...line];
  if (align === "center") {
    const left = Math.floor(gap / 2);
    return [{ text: " ".repeat(left) }, ...line, { text: " ".repeat(gap - left) }];
  }
  return [...line, { text: " ".repeat(gap) }];
}

function longestWord(lines: Line[]): number {
  let max = 0;
  for (const line of lines) {
    for (const w of line
      .map((s) => s.text)
      .join("")
      .split(/\s+/))
      max = Math.max(max, stringWidth(w));
  }
  return max;
}

function renderTable(table: Tokens.Table, bc: BlockCtx): Line[] {
  const cols = table.header.length;
  if (cols === 0) return [];
  const headerRuns = table.header.map((c) => inlineRuns(c.tokens, "md.bold", bc.env));
  const rowRuns = table.rows.map((row) =>
    Array.from({ length: cols }, (_, ci) => inlineRuns(row[ci]?.tokens, bc.base, bc.env)),
  );
  // One unwrapped line list per cell, to measure natural and minimum widths.
  const flat = (runs: StyledSpan[]) => wrapRuns(runs, 100_000);
  const natural = Array.from({ length: cols }, () => TABLE_MIN_COL);
  const minimum = Array.from({ length: cols }, () => TABLE_MIN_COL);
  const measure = (runs: StyledSpan[], ci: number) => {
    const lines = flat(runs);
    natural[ci] = Math.max(natural[ci] ?? 0, ...lines.map(lineWidth));
    minimum[ci] = Math.max(minimum[ci] ?? 0, Math.min(longestWord(lines), TABLE_MIN_WORD_CAP));
  };
  headerRuns.forEach((r, ci) => {
    measure(r, ci);
  });
  for (const row of rowRuns) {
    row.forEach((r, ci) => {
      measure(r, ci);
    });
  }

  const gaps = TABLE_GAP * (cols - 1);
  const avail = bc.width - gaps;
  const minTotal = minimum.reduce((a, b) => a + b, 0);
  if (minTotal > avail) {
    // Too narrow for columns: one "Header: value" record per row.
    const stacked: Line[] = [];
    rowRuns.forEach((r, ri) => {
      if (ri > 0) stacked.push([]);
      headerRuns.forEach((h, ci) => {
        const key = h.map((x) => x.text).join("");
        stacked.push(
          ...wrapRuns([{ text: `${key}: `, style: "md.bold" }, ...(r[ci] ?? [])], bc.width),
        );
      });
    });
    return stacked;
  }
  const widths = [...natural];
  const total = widths.reduce((a, b) => a + b, 0);
  if (total > avail) {
    // Water-filling: narrow columns keep their natural width, the wide ones
    // split what is left evenly (never below their minimum).
    const order = [...Array(cols).keys()].sort((a, b) => (natural[a] ?? 0) - (natural[b] ?? 0));
    let remaining = avail;
    let minLater = minTotal;
    order.forEach((ci, k) => {
      const min = minimum[ci] ?? TABLE_MIN_COL;
      minLater -= min;
      const share = Math.floor(remaining / (cols - k));
      const w = Math.max(min, Math.min(natural[ci] ?? min, share, remaining - minLater));
      widths[ci] = w;
      remaining -= w;
    });
  }

  const gapSpan: StyledSpan = { text: " ".repeat(TABLE_GAP) };
  const renderRow = (cells: StyledSpan[][]): Line[] => {
    const wrapped = cells.map((runs, ci) => wrapRuns(runs, widths[ci] ?? 1));
    const height = Math.max(1, ...wrapped.map((w) => w.length));
    const rows: Line[] = [];
    for (let h = 0; h < height; h++) {
      const row: Line = [];
      wrapped.forEach((cell, ci) => {
        if (ci > 0) row.push(gapSpan);
        const align = table.align[ci] ?? null;
        const part = cell[h] ?? [];
        // The last cell gets no trailing padding.
        if (ci === cols - 1 && align !== "right") {
          const gap = Math.max(0, (widths[ci] ?? 1) - lineWidth(part));
          if (align === "center" && gap > 1) row.push({ text: " ".repeat(Math.floor(gap / 2)) });
          row.push(...part);
        } else row.push(...padCell(part, widths[ci] ?? 1, align));
      });
      rows.push(row);
    }
    return rows;
  };

  const lines: Line[] = [...renderRow(headerRuns)];
  lines.push(
    widths.flatMap((w, ci): StyledSpan[] => [
      ...(ci > 0 ? [gapSpan] : []),
      { text: "─".repeat(w), style: "md.tableBorder" },
    ]),
  );
  const bodies = rowRuns.map(renderRow);
  const multi = bodies.some((b) => b.length > 1);
  bodies.forEach((b, i) => {
    if (multi && i > 0) lines.push([]);
    lines.push(...b);
  });
  return lines;
}

// ---------------------------------------------------------------------------
// Code and JSON
// ---------------------------------------------------------------------------

/** True when a fenced code token ended with its closing fence (false while streaming). */
function codeIsClosed(tok: Tokens.Code): boolean {
  if (tok.codeBlockStyle === "indented") return true;
  const raw = tok.raw.replace(/\s+$/, "");
  const firstNl = raw.indexOf("\n");
  if (firstNl === -1) return false;
  return /(^|\n)\s{0,3}(`{3,}|~{3,})\s*$/.test(raw.slice(firstNl));
}

/**
 * Pretty-prints (2 spaces) JSON that parses and is written compactly (one
 * line). Returns undefined when it is not JSON, is already multi-line, or
 * would lose precision (very long integers).
 */
export function prettyJson(text: string): string | undefined {
  const t = text.trim();
  if (!t || t.length > 200_000 || (t[0] !== "{" && t[0] !== "[")) return undefined;
  if (t.includes("\n")) return undefined;
  if (/\d{16,}/.test(t)) return undefined;
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return undefined;
  }
}

/**
 * Highlighting for a block that is still streaming in. Re-highlighting a big
 * block on every delta is quadratic, so past a size the last full pass is
 * reused for its complete lines and only the new tail is drawn plain.
 */
const STREAM_FULL_MAX = 6000;
let streamMemo: { code: string; lang: string; lines: Line[] } | undefined;

function highlightStreaming(source: string, lang: string | undefined): Line[] {
  if (source.length <= STREAM_FULL_MAX) return highlightCode(source, lang);
  const memo = streamMemo;
  if (memo && memo.lang === lang && source.startsWith(memo.code)) {
    const grown = source.length - memo.code.length;
    if (grown < Math.max(4000, memo.code.length * 0.25)) {
      const cut = memo.code.lastIndexOf("\n") + 1;
      const rest = source.slice(cut).split("\n");
      const tail: Line[] = rest.map((l) => (l ? [{ text: l.replace(/\r$/, "") }] : []));
      return [...memo.lines.slice(0, memo.lines.length - 1), ...tail];
    }
  }
  const lines = highlightCode(source, lang);
  streamMemo = { code: source, lang: lang ?? "", lines };
  return lines;
}

/** Spaces for tabs, so a code row measures what it draws. */
function expandTabs(line: Line): Line {
  return line.some((s) => s.text.includes("\t"))
    ? line.map((s) => ({ ...s, text: s.text.replace(/\t/g, " ".repeat(TAB_WIDTH)) }))
    : line;
}

/** Panel rows of a highlighted source line, by line identity (highlight results are cached). */
const panelRows = new WeakMap<Line, { shape: string; rows: Line[] }>();

function renderCode(tok: Tokens.Code, bc: BlockCtx): Line[] {
  const width = bc.width;
  const closed = codeIsClosed(tok);
  const label = (tok.lang ?? "").trim().split(/\s+/)[0] ?? "";
  const lang = normalizeLanguage(tok.lang);
  let source = decodeEntities(tok.text);
  if (lang === "json" && closed) source = prettyJson(source) ?? source;
  const body: Line[] = closed ? highlightCode(source, lang) : highlightStreaming(source, lang);

  const inner = Math.max(1, width - 2);
  const mark = bc.env.ascii ? ">" : "↪";
  const panel = (content: Line, gutter: string): Line =>
    withBg([{ text: gutter, style: "text.subtle" }, ...content], "md.codeBlock.bg", width);

  const out: Line[] = [];
  if (label) {
    // The language sits at the top-left, dim, on the panel.
    out.push(panel(truncateLine([{ text: label, style: "text.subtle" }], inner), " "));
  }
  const shape = `${width}|${mark}`;
  for (const line of body) {
    // A line seen before (a streaming block re-renders its finished lines) keeps its rows.
    const hit = panelRows.get(line);
    if (hit && hit.shape === shape) {
      for (const r of hit.rows) out.push(r);
      continue;
    }
    // A long line wraps; a continuation row marks itself in the left gutter.
    const rows = hardWrapLine(expandTabs(line), inner).map((row, i) =>
      panel(row, i === 0 ? " " : mark),
    );
    panelRows.set(line, { shape, rows });
    for (const r of rows) out.push(r);
  }
  if (out.length === 0) out.push(panel([], " "));
  return out;
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

const BULLETS = ["•", "◦", "▪"];
const BULLETS_ASCII = ["-", "*", "+"];

function renderList(list: Tokens.List, bc: BlockCtx): Line[] {
  const out: Line[] = [];
  const start = typeof list.start === "number" ? list.start : 1;
  const lastNumber = start + list.items.length - 1;
  const numWidth = String(lastNumber).length;
  const bullets = bc.env.ascii ? BULLETS_ASCII : BULLETS;
  const bullet = bullets[bc.depth % bullets.length] ?? "-";
  list.items.forEach((item, idx) => {
    let marker: string;
    if (list.ordered) marker = `${String(start + idx).padStart(numWidth)}. `;
    else marker = `${bullet} `;
    if (item.task) {
      const box = bc.env.ascii ? (item.checked ? "[x]" : "[ ]") : item.checked ? "☑" : "☐";
      marker = list.ordered ? `${marker}${box} ` : `${box} `;
    }
    const mw = stringWidth(marker);
    const children = item.tokens.filter((t) => t.type !== "checkbox");
    const lines = renderBlocks(
      children,
      {
        ...bc,
        width: Math.max(1, bc.width - mw),
        prose: Math.max(1, bc.prose - mw),
        depth: bc.depth + 1,
      },
      true,
    );
    const rest: StyledSpan[] = [{ text: " ".repeat(mw) }];
    const first: StyledSpan[] = [{ text: marker, style: "md.listMarker" }];
    out.push(...prefixLines(lines.length > 0 ? lines : [[]], first, rest));
  });
  return out;
}

function renderToken(tok: Token, bc: BlockCtx): Line[] {
  const prose = Math.min(bc.width, bc.prose);
  switch (tok.type) {
    case "heading": {
      const h = tok as Tokens.Heading;
      return wrapRuns(inlineRuns(h.tokens, headingStyle(h.depth), bc.env), prose);
    }
    case "paragraph":
    case "text": {
      const p = tok as Tokens.Paragraph | Tokens.Text;
      const runs =
        "tokens" in p && p.tokens
          ? inlineRuns(p.tokens, bc.base, bc.env)
          : textRuns(decodeEntities(p.text), bc.base);
      return wrapRuns(runs, prose);
    }
    case "code":
      return renderCode(tok as Tokens.Code, bc);
    case "list":
      return renderList(tok as Tokens.List, bc);
    case "blockquote": {
      const q = tok as Tokens.Blockquote;
      const inner = renderBlocks(
        q.tokens,
        {
          ...bc,
          width: Math.max(1, bc.width - 2),
          prose: Math.max(1, bc.prose - 2),
          base: "md.quote",
        },
        false,
      );
      const bar: StyledSpan[] = [{ text: "│ ", style: "text.subtle" }];
      return inner.map((l) => [...bar, ...l]);
    }
    case "table":
      return renderTable(tok as Tokens.Table, bc);
    case "hr":
      return [[{ text: "─".repeat(Math.min(bc.width, 32)), style: "md.hr" }]];
    case "html": {
      const text = decodeEntities(
        stripHtmlTags((tok as Tokens.HTML).text.replace(/<br\s*\/?>/gi, "\n"))
          .replace(/\n{3,}/g, "\n\n")
          .replace(/^\n+|\n+$/g, ""),
      );
      if (!text.trim()) return [];
      return text
        .split("\n")
        .flatMap((l) => wrapRuns([{ text: l, ...(bc.base ? { style: bc.base } : {}) }], prose));
    }
    case "space":
    case "def":
      return [];
    default: {
      const raw = (tok as { raw?: string }).raw ?? "";
      return raw.trim() ? wrapRuns([{ text: raw.trim() }], prose) : [];
    }
  }
}

function renderBlocks(tokens: Token[], bc: BlockCtx, tight: boolean): Line[] {
  const out: Line[] = [];
  let prevType: string | undefined;
  for (const tok of tokens) {
    const lines = renderToken(tok, bc);
    if (lines.length === 0) continue;
    // One blank line between blocks. Inside a list item, a nested list or
    // a plain "text" continuation follows directly.
    if (out.length > 0) {
      const attach = tight && (tok.type === "list" || tok.type === "text" || prevType === "text");
      if (!attach) out.push([]);
    }
    out.push(...lines);
    prevType = tok.type;
  }
  return out;
}

const blockCache = new Map<string, Line[]>();
const BLOCK_CACHE_MAX = 2000;
/** The render of the last (possibly still growing) block of the previous call. */
let tailMemo: { key: string; lines: Line[] } | undefined;

const LEX_OPTS = { gfm: true, breaks: false } as const;

/**
 * The source of the last render up to (not including) its final block, with
 * that part's tokens. While an answer streams, the next render starts with the
 * same text, so only the tail is lexed again: lexing a whole stream would be
 * O(n^2) over its deltas.
 */
let lexMemo: { stable: string; tokens: Token[] } | undefined;

interface Lexed {
  tokens: Token[];
  /** How many leading tokens are the very objects of the previous call. */
  reused: number;
  /** How many leading tokens are final (everything before the last block). */
  headLen: number;
}

/** Lexes `src`, reusing the memoised tokens of an unchanged stable prefix. */
function lexIncremental(src: string): Lexed {
  const memo = lexMemo;
  let tokens: Token[];
  let reused = 0;
  if (memo && src.startsWith(memo.stable)) {
    tokens = memo.tokens.concat(marked.lexer(src.slice(memo.stable.length), LEX_OPTS));
    reused = memo.tokens.length;
  } else {
    tokens = marked.lexer(src, LEX_OPTS);
  }
  // The final non-space block can still grow or change; everything before it is final.
  let last = tokens.length - 1;
  while (last >= 0 && tokens[last]?.type === "space") last--;
  const headLen = Math.max(0, last);
  // Normally the stable text only grows; when the last block shrank back
  // (trailing blank lines), it is rebuilt from the head.
  const incremental = memo !== undefined && reused > 0 && headLen >= reused;
  const fresh = tokens.slice(incremental ? reused : 0, headLen);
  // A reference definition changes how later links lex, and the raw text must
  // add up to the source; without either guarantee, lex everything next time.
  let offset = incremental && memo ? memo.stable.length : 0;
  let sound = true;
  for (const t of fresh) {
    if (t.type === "def" || !src.startsWith(t.raw, offset)) {
      sound = false;
      break;
    }
    offset += t.raw.length;
  }
  if (sound && offset > 0) {
    const keep = incremental && memo ? memo.tokens : [];
    lexMemo = { stable: src.slice(0, offset), tokens: keep.concat(fresh) };
  } else {
    lexMemo = undefined;
  }
  return { tokens, reused, headLen };
}

/**
 * The rendered rows of the first `count` tokens of the previous call, so a
 * streaming answer does not re-assemble its finished blocks on every delta.
 */
let renderMemo: { prefix: string; count: number; lastTok: Token; lines: Line[] } | undefined;

/**
 * Renders Markdown into styled Lines (token style names, theme independent),
 * word-wrapped to `ctx.width - 1` (prose to at most PROSE_MAX_WIDTH columns;
 * code blocks and tables use the full width). Finished top-level blocks are
 * cached, and the lexer and renderer only re-read the unfinished tail, so a
 * streaming answer costs work proportional to its tail.
 */
export function renderMarkdown(content: string, ctx?: RenderCtx): Line[] {
  if (!content) return [];
  const width = Math.max(10, (ctx?.width ?? DEFAULT_WIDTH) - 1);
  const env: Env = {
    hyperlinks: Boolean(ctx?.caps?.hyperlinks),
    // Legacy consoles ("basic") lack the newer glyphs (☑ ◦ ▪ ↪ ⋮) as well: use ASCII for those.
    ascii: (ctx?.caps?.unicode ?? "full") !== "full",
  };
  // Bare JSON (a tool result shown as text) reads as a JSON code block.
  const trimmed = content.trimStart();
  if ((trimmed[0] === "{" || trimmed[0] === "[") && prettyJson(content)) {
    return renderMarkdown(`\`\`\`json\n${content.trim()}\n\`\`\``, ctx);
  }
  let lexed: Lexed;
  try {
    lexed = lexIncremental(content.includes("\r") ? content.replace(/\r\n?/g, "\n") : content);
  } catch {
    // The lexer does not throw on any input we know of; fall back to plain text.
    lexMemo = undefined;
    renderMemo = undefined;
    return content.split("\n").map((l) => (l ? [{ text: l }] : []));
  }
  const { tokens, reused, headLen } = lexed;
  const prefix = `${width}\u0000${env.hyperlinks ? 1 : 0}${env.ascii ? 1 : 0}\u0000`;
  const bc: BlockCtx = { width, prose: PROSE_MAX_WIDTH, depth: 0, env };
  let lastIdx = tokens.length - 1;
  while (lastIdx >= 0 && tokens[lastIdx]?.type === "space") lastIdx--;

  // Resume from the previous call's finished rows when they still apply.
  let out: Line[] = [];
  let from = 0;
  const rm = renderMemo;
  if (rm && rm.prefix === prefix && rm.count <= reused && tokens[rm.count - 1] === rm.lastTok) {
    out = rm.lines.slice();
    from = rm.count;
  }
  let memoAt = -1;
  let memoLen = 0;
  for (let ti = from; ti < tokens.length; ti++) {
    const tok = tokens[ti] as Token;
    if (tok.type !== "space") {
      const key = prefix + tok.raw;
      let lines = blockCache.get(key);
      if (lines) {
        // Least recently used: a hit moves the entry to the back.
        blockCache.delete(key);
        blockCache.set(key, lines);
      } else if (tailMemo?.key === key) {
        lines = tailMemo.lines;
      } else {
        lines = renderBlocks([tok], bc, false);
      }
      if (ti === lastIdx) {
        // The last block may still grow: it must not push finished blocks out of the cache.
        if (!blockCache.has(key)) tailMemo = { key, lines };
      } else if (!blockCache.has(key)) {
        if (blockCache.size >= BLOCK_CACHE_MAX)
          blockCache.delete(blockCache.keys().next().value as string);
        blockCache.set(key, lines);
      }
      if (lines.length > 0) {
        if (out.length > 0) out.push([]);
        for (const l of lines) out.push(l);
      }
    }
    if (ti === headLen - 1) {
      memoAt = ti;
      memoLen = out.length;
    }
  }
  if (memoAt >= 0) {
    renderMemo = {
      prefix,
      count: memoAt + 1,
      lastTok: tokens[memoAt] as Token,
      lines: out.slice(0, memoLen),
    };
  } else if (rm && rm.prefix === prefix && from === rm.count) {
    // Nothing new became final: keep the memo.
  } else if (headLen === 0) {
    renderMemo = undefined;
  }
  return out;
}

/**
 * Word wrap for text whose spacing matters (a typed message, a reasoning
 * trace): tabs become spaces, leading indentation and runs of spaces inside a
 * row are kept, and a continuation row keeps the indentation of its line.
 * Only the spaces at a wrap point are dropped. A word longer than the row is
 * broken between graphemes. Takes one logical line (no \n); an empty line
 * gives one empty row.
 */
export function wrapPreserved(text: string, width: number, style?: string): Line[] {
  const max = Math.max(1, width);
  const src = text.replace(/\r/g, "").replace(/\t/g, " ".repeat(TAB_WIDTH));
  const mk = (t: string): Line => (t ? [style ? { text: t, style } : { text: t }] : []);
  if (!src.trim()) return [[]];
  const lead = /^ */.exec(src)?.[0].length ?? 0;
  // A deep indent must not eat the whole row.
  const indent = Math.min(lead, Math.floor(max / 2));
  const pad = " ".repeat(indent);
  const rows: string[] = [];
  let cur = pad;
  let curW = indent;
  const flush = () => {
    rows.push(cur);
    cur = pad;
    curW = indent;
  };
  let pending = "";
  for (const part of src.slice(lead).split(/( +)/)) {
    if (!part) continue;
    if (part.startsWith(" ")) {
      pending = part;
      continue;
    }
    const w = stringWidth(part);
    if (curW > indent && curW + pending.length + w <= max) {
      cur += pending + part;
      curW += pending.length + w;
    } else if (curW === indent && indent + w <= max) {
      cur += part;
      curW += w;
    } else {
      if (curW > indent) flush();
      if (indent + w <= max) {
        cur += part;
        curW += w;
      } else {
        for (const g of getGraphemes(part)) {
          const gw = graphemeWidth(g);
          if (curW + gw > max && curW > indent) flush();
          cur += g;
          curW += gw;
        }
      }
    }
    pending = "";
  }
  rows.push(cur);
  return rows.map(mk);
}
