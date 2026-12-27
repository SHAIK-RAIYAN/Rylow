import { marked, type Token, type Tokens } from "marked";
import type { Line, StyledSpan } from "../renderer/interface.js";
import { highlightCode, normalizeLanguage } from "./highlight.js";
import type { RenderCtx } from "./types.js";
import {
  getGraphemes,
  graphemeWidth,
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
/** Code lines are never wrapped; they are cut with an ellipsis. */
const CODE_GUTTER = "│ ";

interface BlockCtx {
  /** Columns available to this block (indent already removed). */
  width: number;
  /** Style every inline run starts from (e.g. "md.quote" inside a block quote). */
  base?: string | undefined;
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
const HTML_TAG_RE = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>|<!--[\s\S]*?-->/g;

/**
 * Inline HTML becomes plain text: a lone tag (<b>, </kbd>, <span class="x">)
 * is dropped and its inner text, which arrives as its own token, is kept. A
 * "<" that does not start a tag stays as typed.
 */
function inlineHtmlText(html: string): string {
  return decodeEntities(html.replace(HTML_TAG_RE, ""));
}

/** Style of an inline run nested in `base`: later tokens win where they overlap. */
function mix(base: string | undefined, token: string): string {
  return base ? `${base}+${token}` : token;
}

/**
 * Flattens inline tokens into styled runs. A run whose text is "\n" is a hard
 * line break.
 */
function inlineRuns(tokens: Token[] | undefined, base: string | undefined): StyledSpan[] {
  const out: StyledSpan[] = [];
  const add = (text: string, style: string | undefined) => {
    if (!text) return;
    out.push(style ? { text, style } : { text });
  };
  for (const tok of tokens ?? []) {
    switch (tok.type) {
      case "strong":
        out.push(...inlineRuns((tok as Tokens.Strong).tokens, mix(base, "md.bold")));
        break;
      case "em":
        out.push(...inlineRuns((tok as Tokens.Em).tokens, mix(base, "md.italic")));
        break;
      case "del":
        out.push(...inlineRuns((tok as Tokens.Del).tokens, mix(base, "md.strike")));
        break;
      case "codespan":
        add(decodeEntities((tok as Tokens.Codespan).text), mix(base, "md.code"));
        break;
      case "br":
        out.push({ text: "\n" });
        break;
      case "checkbox":
        // The list renderer draws "[x] " itself; a loose item keeps the token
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
        const inner = inlineRuns(link.tokens, mix(base, "md.link"));
        const label = inner.map((r) => r.text).join("");
        out.push(...inner);
        // The URL is shown (muted) only when it says something the text does not.
        const href = link.href ?? "";
        if (href && href !== label && href !== `mailto:${label}`) {
          add(` (${href})`, mix(base, "text.subtle"));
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
          out.push(...inlineRuns(t.tokens, base));
        } else {
          add(decodeEntities(t.text), base);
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
    if (last && last.style === span.style) last.text += span.text;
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
          if (curW + gw > max) {
            if (chunk) append({ text: chunk, style: s.style });
            chunk = "";
            newLine();
          }
          chunk += g;
          curW += gw;
        }
        if (chunk) append({ text: chunk, style: s.style });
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
        pendingSpace = { text: " ", style: run.style };
      } else {
        word.push({ text: part, style: run.style });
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

function headingStyle(depth: number): string {
  if (depth === 1) return "md.heading1";
  if (depth === 2) return "md.heading2";
  if (depth === 3) return "md.heading3";
  return "md.heading";
}

function cellRuns(cell: Tokens.TableCell, base: string | undefined): StyledSpan[] {
  return inlineRuns(cell.tokens, base);
}

function padCell(line: Line, width: number, align: "left" | "right" | "center" | null): Line {
  const clipped = truncateLine(line, width);
  const gap = Math.max(0, width - lineWidth(clipped));
  if (align === "right") return [{ text: " ".repeat(gap) }, ...clipped];
  if (align === "center") {
    const left = Math.floor(gap / 2);
    return [{ text: " ".repeat(left) }, ...clipped, { text: " ".repeat(gap - left) }];
  }
  return [...clipped, { text: " ".repeat(gap) }];
}

function renderTable(table: Tokens.Table, bc: BlockCtx): Line[] {
  const cols = table.header.length;
  if (cols === 0) return [];
  const headerLines = table.header.map((c) => wrapRuns(cellRuns(c, "md.bold"), 10_000)[0] ?? []);
  const rowLines = table.rows.map((row) =>
    row.map((c) => wrapRuns(cellRuns(c, bc.base), 10_000)[0] ?? []),
  );
  // Natural column widths, then shrink the widest columns until the table fits.
  const widths = Array.from({ length: cols }, (_, ci) =>
    Math.max(1, lineWidth(headerLines[ci] ?? []), ...rowLines.map((r) => lineWidth(r[ci] ?? []))),
  );
  const chrome = cols * 3 + 1; // "│ " + " │ " ... " │"
  if (cols * 3 + chrome > bc.width) {
    // Too narrow for even the smallest table: one "Header: value" block per row.
    const stacked: Line[] = [];
    rowLines.forEach((r, ri) => {
      if (ri > 0) stacked.push([]);
      headerLines.forEach((h, ci) => {
        const runs = [
          { text: `${h.map((x) => x.text).join("")}: `, style: "md.bold" },
          ...(r[ci] ?? []),
        ];
        stacked.push(...wrapRuns(runs, bc.width));
      });
    });
    return stacked;
  }
  const room = Math.max(cols * 3, bc.width - chrome);
  let total = widths.reduce((a, b) => a + b, 0);
  while (total > room) {
    let widest = 0;
    for (let i = 1; i < cols; i++) if ((widths[i] ?? 0) > (widths[widest] ?? 0)) widest = i;
    if ((widths[widest] ?? 0) <= 3) break;
    widths[widest] = (widths[widest] ?? 0) - 1;
    total--;
  }
  const border = (l: string, m: string, r: string): Line => [
    { text: l + widths.map((w) => "─".repeat(w + 2)).join(m) + r, style: "md.tableBorder" },
  ];
  const row = (cells: Line[]): Line => {
    const out: Line = [{ text: "│", style: "md.tableBorder" }];
    cells.forEach((cell, ci) => {
      out.push({ text: " " });
      out.push(...padCell(cell, widths[ci] ?? 1, table.align[ci] ?? null));
      out.push({ text: " " }, { text: "│", style: "md.tableBorder" });
    });
    return out;
  };
  const lines: Line[] = [border("┌", "┬", "┐"), row(headerLines), border("├", "┼", "┤")];
  for (const r of rowLines) lines.push(row(Array.from({ length: cols }, (_, ci) => r[ci] ?? [])));
  lines.push(border("└", "┴", "┘"));
  return lines;
}

/** True when a fenced code token ended with its closing fence (false while streaming). */
function codeIsClosed(tok: Tokens.Code): boolean {
  if (tok.codeBlockStyle === "indented") return true;
  const raw = tok.raw.replace(/\s+$/, "");
  const firstNl = raw.indexOf("\n");
  if (firstNl === -1) return false;
  return /(^|\n)\s{0,3}(`{3,}|~{3,})\s*$/.test(raw.slice(firstNl));
}

function renderCode(tok: Tokens.Code, bc: BlockCtx): Line[] {
  const width = bc.width;
  const lang = normalizeLanguage(tok.lang);
  const label = (tok.lang ?? "").trim().split(/\s+/)[0] ?? "";
  // An unclosed fence is a code block so far; it is highlighted only once it
  // closes, so colors do not flicker while the block streams in.
  const source = decodeEntities(tok.text);
  const body: Line[] = codeIsClosed(tok)
    ? highlightCode(source, lang ?? tok.lang)
    : source.split("\n").map((l) => (l ? [{ text: l.replace(/\r$/, "") }] : []));
  const gutter: StyledSpan = { text: CODE_GUTTER, style: "md.codeBlock.bg+border.default" };
  const inner = Math.max(1, width - stringWidth(CODE_GUTTER));
  const out: Line[] = [];
  if (label) {
    // The language sits at the top-left, next to the gutter, not at the far right.
    const shown = truncateLine([{ text: label, style: "text.subtle" }], inner);
    out.push([gutter, ...withBg(shown, "md.codeBlock.bg", inner)]);
  }
  for (const line of body) {
    const clipped = truncateLine(line, inner);
    out.push([gutter, ...withBg(clipped, "md.codeBlock.bg", inner)]);
  }
  return out;
}

function renderList(list: Tokens.List, bc: BlockCtx): Line[] {
  const out: Line[] = [];
  const start = typeof list.start === "number" ? list.start : 1;
  const lastNumber = start + list.items.length - 1;
  const numWidth = String(lastNumber).length;
  list.items.forEach((item, idx) => {
    let marker: string;
    if (list.ordered) marker = `${String(start + idx).padStart(numWidth)}. `;
    else marker = "• ";
    if (item.task) marker += item.checked ? "[x] " : "[ ] ";
    const mw = stringWidth(marker);
    const children = item.tokens.filter((t) => t.type !== "checkbox");
    const lines = renderBlocks(children, { ...bc, width: Math.max(1, bc.width - mw) }, true);
    const rest: StyledSpan[] = [{ text: " ".repeat(mw) }];
    const first: StyledSpan[] = [{ text: marker, style: "md.listMarker" }];
    out.push(...prefixLines(lines.length > 0 ? lines : [[]], first, rest));
  });
  return out;
}

function renderToken(tok: Token, bc: BlockCtx): Line[] {
  switch (tok.type) {
    case "heading": {
      const h = tok as Tokens.Heading;
      return wrapRuns(inlineRuns(h.tokens, headingStyle(h.depth)), bc.width);
    }
    case "paragraph":
    case "text": {
      const p = tok as Tokens.Paragraph | Tokens.Text;
      const runs =
        "tokens" in p && p.tokens
          ? inlineRuns(p.tokens, bc.base)
          : [{ text: decodeEntities(p.text), ...(bc.base ? { style: bc.base } : {}) }];
      return wrapRuns(runs, bc.width);
    }
    case "code":
      return renderCode(tok as Tokens.Code, bc);
    case "list":
      return renderList(tok as Tokens.List, bc);
    case "blockquote": {
      const q = tok as Tokens.Blockquote;
      const inner = renderBlocks(
        q.tokens,
        { width: Math.max(1, bc.width - 2), base: "md.quote" },
        false,
      );
      const bar: StyledSpan[] = [{ text: "│ ", style: "border.default" }];
      return inner.map((l) => [...bar, ...l]);
    }
    case "table":
      return renderTable(tok as Tokens.Table, bc);
    case "hr":
      return [[{ text: "─".repeat(Math.min(bc.width, 60)), style: "md.hr" }]];
    case "html": {
      const text = decodeEntities(
        (tok as Tokens.HTML).text
          .replace(/<br\s*\/?>/gi, "\n")
          .replace(HTML_TAG_RE, "")
          .replace(/\n{3,}/g, "\n\n")
          .replace(/^\n+|\n+$/g, ""),
      );
      if (!text.trim()) return [];
      return text
        .split("\n")
        .flatMap((l) => wrapRuns([{ text: l, ...(bc.base ? { style: bc.base } : {}) }], bc.width));
    }
    case "space":
    case "def":
      return [];
    default: {
      const raw = (tok as { raw?: string }).raw ?? "";
      return raw.trim() ? wrapRuns([{ text: raw.trim() }], bc.width) : [];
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
const BLOCK_CACHE_MAX = 300;

const LEX_OPTS = { gfm: true, breaks: false } as const;

/**
 * The source of the last render up to (not including) its final block, with
 * that part's tokens. While an answer streams, the next render starts with the
 * same text, so only the tail is lexed again: lexing a whole stream would be
 * O(n^2) over its deltas.
 */
let lexMemo: { stable: string; tokens: Token[] } | undefined;

/** Lexes `src`, reusing the memoised tokens of an unchanged stable prefix. */
function lexIncremental(src: string): Token[] {
  const memo = lexMemo;
  let tokens: Token[];
  if (memo && src.startsWith(memo.stable)) {
    tokens = [...memo.tokens, ...marked.lexer(src.slice(memo.stable.length), LEX_OPTS)];
  } else {
    tokens = marked.lexer(src, LEX_OPTS);
  }
  // The final non-space block can still grow or change; everything before it is final.
  let last = tokens.length - 1;
  while (last >= 0 && tokens[last]?.type === "space") last--;
  const head = tokens.slice(0, Math.max(0, last));
  const stable = head.map((t) => t.raw).join("");
  // A reference definition changes how later links lex, and the raw text must
  // add up to the source; without either guarantee, lex everything next time.
  const sound = !head.some((t) => t.type === "def") && src.startsWith(stable);
  lexMemo = sound && stable ? { stable, tokens: head } : undefined;
  return tokens;
}

/**
 * Renders Markdown into styled Lines (token style names, theme independent),
 * word-wrapped to `ctx.width - 1`. Finished top-level blocks are cached by
 * their source text and width, and the lexer only re-reads the unfinished
 * tail, so a streaming answer costs work proportional to its tail.
 */
export function renderMarkdown(content: string, ctx?: RenderCtx): Line[] {
  if (!content) return [];
  const width = Math.max(10, (ctx?.width ?? DEFAULT_WIDTH) - 1);
  let tokens: Token[];
  try {
    tokens = lexIncremental(content.replace(/\r\n?/g, "\n"));
  } catch {
    // The lexer does not throw on any input we know of; fall back to plain text.
    lexMemo = undefined;
    return content.split("\n").map((l) => (l ? [{ text: l }] : []));
  }
  const out: Line[] = [];
  for (const tok of tokens) {
    if (tok.type === "space") continue;
    const key = `${width}\u0000${tok.raw}`;
    let lines = blockCache.get(key);
    if (!lines) {
      lines = renderBlocks([tok], { width }, false);
      if (blockCache.size >= BLOCK_CACHE_MAX)
        blockCache.delete(blockCache.keys().next().value as string);
      blockCache.set(key, lines);
    }
    if (lines.length === 0) continue;
    if (out.length > 0) out.push([]);
    out.push(...lines);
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
