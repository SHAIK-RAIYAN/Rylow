import type { Line } from "../renderer/interface.js";

// biome-ignore lint/suspicious/noControlCharactersInRegex: standard ANSI escape sequence regex
const ANSI_REGEX = /\x1b\[[0-9;:?]*[a-zA-Z~]/g;

/** Columns a tab character occupies, both when measured and when drawn. */
export const TAB_WIDTH = 4;

const PRINTABLE_ASCII = /^[ -~]*$/;
const COMBINING = /^\p{M}$/u;
const EMOJI_PRESENTATION = /^\p{Emoji_Presentation}$/u;

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

/**
 * Returns grapheme clusters of a string using Unicode segmenter.
 */
export function getGraphemes(str: string): string[] {
  if (!str) return [];
  return Array.from(segmenter.segment(str), (s) => s.segment);
}

/**
 * Determines terminal display width for a single grapheme cluster.
 */
export function graphemeWidth(grapheme: string): number {
  if (!grapheme) return 0;
  const cp = grapheme.codePointAt(0) ?? 0;

  // A tab is drawn as TAB_WIDTH spaces (see sanitizeSpanText), so it is
  // measured as TAB_WIDTH columns: what is measured is what is rendered.
  if (cp === 0x09) return TAB_WIDTH;

  // Zero width: combining marks, zero-width spaces/joiners, variation
  // selectors and controls on their own.
  if (
    cp < 0x20 ||
    (cp >= 0x7f && cp < 0xa0) ||
    COMBINING.test(String.fromCodePoint(cp)) ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x2060 && cp <= 0x2064) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef)
  ) {
    return 0;
  }

  // Emoji: an explicit emoji presentation (VS16), a ZWJ sequence, or a
  // character whose default presentation is emoji (✅ ❌ ⚡ ⏳ ⭐ 🚀 …).
  if (
    grapheme.includes("️") ||
    grapheme.includes("‍") ||
    EMOJI_PRESENTATION.test(String.fromCodePoint(cp))
  ) {
    return 2;
  }

  // East Asian Wide and Fullwidth.
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f000 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x2fffd) ||
    (cp >= 0x30000 && cp <= 0x3fffd)
  ) {
    return 2;
  }

  return 1;
}

/**
 * Calculates display width of a string considering wide characters and stripping ANSI.
 */
export function stringWidth(str: string): number {
  if (!str) return 0;
  // Printable ASCII is one column per character: skip the grapheme segmenter.
  if (PRINTABLE_ASCII.test(str)) return str.length;
  const clean = str.replace(ANSI_REGEX, "");
  let width = 0;
  for (const seg of segmenter.segment(clean)) {
    width += graphemeWidth(seg.segment);
  }
  return width;
}

/**
 * Finds the UTF-16 offset of the previous grapheme cluster boundary before offset.
 */
export function getPreviousGraphemeOffset(str: string, offset: number): number {
  if (offset <= 0 || !str) return 0;
  let prev = 0;
  for (const seg of segmenter.segment(str)) {
    if (seg.index >= offset) break;
    prev = seg.index;
  }
  return prev;
}

/**
 * Finds the UTF-16 offset of the next grapheme cluster boundary after offset.
 */
export function getNextGraphemeOffset(str: string, offset: number): number {
  if (offset >= str.length || !str) return str.length;
  for (const seg of segmenter.segment(str)) {
    const end = seg.index + seg.segment.length;
    if (end > offset) return end;
  }
  return str.length;
}

/**
 * Calculates total visible width of a Line.
 */
export function lineWidth(line: Line): number {
  return line.reduce((acc, span) => acc + stringWidth(span.text), 0);
}

/**
 * Truncates text in the middle with an ellipsis (…) so it fits maxWidth
 * columns, cutting only between graphemes.
 */
export function truncateMiddle(text: string, maxWidth: number): string {
  if (stringWidth(text) <= maxWidth) return text;
  if (maxWidth <= 0) return "";
  const graphemes = getGraphemes(text);
  // One column for the ellipsis; the rest is split between head and tail.
  const budget = maxWidth - 1;
  const headBudget = Math.ceil(budget / 2);
  let head = "";
  let used = 0;
  for (const g of graphemes) {
    const w = graphemeWidth(g);
    if (used + w > headBudget) break;
    head += g;
    used += w;
  }
  // Columns the head could not use (a wide grapheme at the cut) go to the tail.
  const tailLimit = budget - used;
  let tail = "";
  used = 0;
  for (let i = graphemes.length - 1; i >= 0; i--) {
    const g = graphemes[i] ?? "";
    const w = graphemeWidth(g);
    if (used + w > tailLimit) break;
    tail = g + tail;
    used += w;
  }
  return `${head}…${tail}`;
}

/** Collapses every whitespace run to one space and trims, so text stays on one row. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Converts an array of Lines (Span[][]) into a plain multi-line string.
 */
export function linesToString(lines: Line[]): string {
  return lines.map((l) => l.map((s) => s.text).join("")).join("\n");
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: SGR escape sequences
const SGR_SPLIT_REGEX = /(\x1b\[[0-9;:]*m)/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: SGR escape sequences
const SGR_ONLY_REGEX = /^\x1b\[[0-9;:]*m$/;
// Any escape sequence (CSI, OSC, other ESC) or C0/DEL control except \n.
const CONTROL_REGEX =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal control characters
  /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[ -~]?|[\x00-\x09\x0b-\x1f\x7f]/g;

/**
 * Makes span text safe to place on one terminal row: tabs become 4 spaces,
 * SGR color sequences are kept, every other escape sequence and control
 * character is removed. Newlines are kept; split them with `splitLineOnNewlines`.
 */
export function sanitizeSpanText(text: string): string {
  if (!text) return text;
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ".repeat(TAB_WIDTH))
    .replace(CONTROL_REGEX, (m) => (SGR_ONLY_REGEX.test(m) ? m : ""));
}

/**
 * Sanitizes every span of a Line and splits it into several Lines wherever a
 * span contains a newline, so no rendered row ever holds a raw `\n`.
 */
export function splitLineOnNewlines(line: Line): Line[] {
  const out: Line[] = [[]];
  for (const span of line) {
    const parts = sanitizeSpanText(span.text).split("\n");
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) out.push([]);
      const text = parts[i] ?? "";
      if (text) {
        (out[out.length - 1] as Line).push(
          span.link ? { text, style: span.style, link: span.link } : { text, style: span.style },
        );
      }
    }
  }
  return out;
}

/**
 * Clips a Line to at most `maxWidth` display columns. When it is too wide,
 * graphemes are kept while they fit in `maxWidth - 1` columns and `…` is
 * appended, so the result never exceeds `maxWidth`. SGR sequences inside span
 * text take no columns and are kept.
 */
export function truncateLine(line: Line, maxWidth: number, ellipsis = "…"): Line {
  if (lineWidth(line) <= maxWidth) return line;
  const ellipsisWidth = stringWidth(ellipsis);
  const budget = Math.max(0, maxWidth - ellipsisWidth);
  const out: Line = [];
  let used = 0;
  for (const span of line) {
    let text = "";
    let full = false;
    for (const piece of span.text.split(SGR_SPLIT_REGEX)) {
      if (SGR_ONLY_REGEX.test(piece)) {
        text += piece;
        continue;
      }
      for (const g of getGraphemes(piece)) {
        const w = graphemeWidth(g);
        if (used + w > budget) {
          full = true;
          break;
        }
        used += w;
        text += g;
      }
      if (full) break;
    }
    if (full) {
      if (maxWidth > 0) out.push({ ...span, text: `${text}${ellipsis}` });
      return out;
    }
    out.push({ ...span, text });
  }
  return out;
}

/**
 * Width of a bordered box: one column narrower than the space it is given
 * (the last terminal column stays free), at most 100 columns.
 */
export function boxWidthFor(width: number | undefined): number {
  return Math.min(Math.max(width || 80, 20) - 1, 100);
}

/**
 * Width of the input composer box: uses the full available terminal width
 * (leaving 1 column free on the right edge).
 */
export function composerBoxWidthFor(width: number | undefined): number {
  return Math.max(width || 80, 20) - 1;
}

/**
 * Puts every span of a line on the background of `bgToken` ("bg.selection",
 * "diff.add.bg", ...): each span's style becomes "<style>+<bgToken>". With
 * `fillWidth` the line is padded with background-colored spaces to that many
 * columns. Where the terminal has no color the background token resolves to
 * nothing and the line looks as before.
 */
export function withBg(line: Line, bgToken: string, fillWidth?: number): Line {
  const out: Line = line.map((span) => ({
    ...span,
    style: span.style ? `${span.style}+${bgToken}` : bgToken,
  }));
  if (fillWidth !== undefined) {
    const pad = fillWidth - lineWidth(line);
    if (pad > 0) out.push({ text: " ".repeat(pad), style: bgToken });
  }
  return out;
}

/**
 * One bordered box row "│ content… │" whose content is clipped and padded to
 * innerWidth. With `bgToken` the content and padding sit on that background.
 */
export function boxRow(content: Line, innerWidth: number, border = "│", bgToken?: string): Line {
  const clipped = truncateLine(content, innerWidth);
  const pad = " ".repeat(Math.max(0, innerWidth - lineWidth(clipped)));
  const body: Line = bgToken
    ? withBg([...clipped, { text: pad }], bgToken)
    : [...clipped, { text: pad }];
  return [
    { text: `${border} `, style: "border" },
    ...body,
    { text: ` ${border}`, style: "border" },
  ];
}

/**
 * Hard-wraps a Line to rows of at most `width` columns, cutting between
 * graphemes (code, where spacing is content). An empty line gives one empty row.
 */
export function hardWrapLine(line: Line, width: number): Line[] {
  const max = Math.max(1, width);
  if (lineWidth(line) <= max) return [line];
  const rows: Line[] = [];
  let cur: Line = [];
  let used = 0;
  for (const span of line) {
    let chunk = "";
    const flush = () => {
      if (chunk) cur.push({ ...span, text: chunk });
      chunk = "";
    };
    for (const g of getGraphemes(span.text)) {
      const w = graphemeWidth(g);
      if (used + w > max && used > 0) {
        flush();
        rows.push(cur);
        cur = [];
        used = 0;
      }
      chunk += g;
      used += w;
    }
    flush();
  }
  rows.push(cur);
  return rows;
}
