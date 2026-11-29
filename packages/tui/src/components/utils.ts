import type { Line } from "../renderer/interface.js";

// biome-ignore lint/suspicious/noControlCharactersInRegex: standard ANSI escape sequence regex
const ANSI_REGEX = /\x1b\[[0-9;]*[a-zA-Z~]/g;
const EXTENDED_PICTOGRAPHIC_REGEX = /\p{Extended_Pictographic}/u;

const { eastAsianWidth } = require("get-east-asian-width");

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

  // Zero-width characters (combining marks, variation selectors, etc.)
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x200b && cp <= 0x200f) ||
    (cp >= 0x2028 && cp <= 0x202e) ||
    (cp >= 0xfe00 && cp <= 0xfe0e) ||
    (cp >= 0xe0100 && cp <= 0xe01ef)
  ) {
    return 0;
  }

  // 2 if the grapheme contains U+FE0F or a ZWJ
  if (grapheme.includes("\uFE0F") || grapheme.includes("\u200D")) {
    return 2;
  }

  // First code point is Extended_Pictographic with default emoji presentation
  const firstChar = String.fromCodePoint(cp);
  if (EXTENDED_PICTOGRAPHIC_REGEX.test(firstChar)) {
    return 2;
  }

  // East Asian Wide or Fullwidth
  if (eastAsianWidth(cp) === 2) {
    return 2;
  }

  return 1;
}

/**
 * Calculates display width of a string considering wide characters and stripping ANSI.
 */
export function stringWidth(str: string): number {
  if (!str) return 0;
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
 * Truncates text in the middle with an ellipsis (…) if it exceeds maxWidth.
 */
export function truncateMiddle(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (maxWidth === 1) return "…";
  if (stringWidth(text) <= maxWidth) return text;

  const graphemes = getGraphemes(text);
  const budget = maxWidth - 1; // 1 column for …
  const headBudget = Math.floor(budget / 2);
  const tailBudget = budget - headBudget;

  let head = "";
  let headW = 0;
  for (const g of graphemes) {
    const gw = graphemeWidth(g);
    if (headW + gw > headBudget) break;
    head += g;
    headW += gw;
  }

  let tail = "";
  let tailW = 0;
  for (let i = graphemes.length - 1; i >= 0; i--) {
    const g = graphemes[i];
    if (!g) continue;
    const gw = graphemeWidth(g);
    if (tailW + gw > tailBudget) break;
    tail = g + tail;
    tailW += gw;
  }

  return `${head}…${tail}`;
}

/**
 * Sanitizes span text: replaces tabs with 4 spaces and strips non-SGR control characters.
 */
export function sanitizeSpanText(text: string): string {
  if (!text) return "";
  const noTabs = text.replace(/\t/g, "    ");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character removal
  return noTabs.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

/**
 * Truncates a plain string with '…' so its total display width does not exceed maxWidth.
 */
export function truncateText(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (stringWidth(text) <= maxWidth) return text;
  const budget = Math.max(0, maxWidth - 1);
  let res = "";
  let w = 0;
  for (const seg of segmenter.segment(text)) {
    const gw = graphemeWidth(seg.segment);
    if (w + gw > budget) break;
    w += gw;
    res += seg.segment;
  }
  return `${res}…`;
}

/**
 * Truncates a Line or string so its total display width does not exceed maxWidth.
 * When the next grapheme would cause total width to exceed maxWidth - 1,
 * it cuts and appends '…'.
 */
export function truncateLine(line: Line, maxWidth: number): Line;
export function truncateLine(line: string, maxWidth: number): string;
export function truncateLine(line: Line | string, maxWidth: number): Line | string {
  if (typeof line === "string") {
    return truncateText(line, maxWidth);
  }
  if (maxWidth <= 0) return [];
  const total = lineWidth(line);
  if (total <= maxWidth) return line;

  const budget = Math.max(0, maxWidth - 1);
  let curWidth = 0;
  const result: Line = [];

  for (const span of line) {
    if (curWidth >= budget) break;
    const segs = getGraphemes(span.text);
    let spanText = "";
    for (const g of segs) {
      const gw = graphemeWidth(g);
      if (curWidth + gw > budget) {
        curWidth = budget + 1; // mark exhausted
        break;
      }
      spanText += g;
      curWidth += gw;
    }
    if (spanText.length > 0) {
      result.push({ text: spanText, style: span.style });
    }
    if (curWidth > budget) break;
  }

  const lastStyle = line[line.length - 1]?.style;
  const lastSpan = result[result.length - 1];
  if (lastSpan && lastSpan.style === lastStyle) {
    lastSpan.text += "…";
  } else {
    result.push({ text: "…", style: lastStyle });
  }

  return result;
}

/**
 * Normalizes a list of live lines: splits on \n, sanitizes characters, and truncates to maxWidth.
 */
export function prepareLiveLines(lines: Line[], maxWidth: number): Line[] {
  const flattened: Line[] = [];

  for (const line of lines) {
    let currentLine: Line = [];

    for (const span of line) {
      const sanitized = sanitizeSpanText(span.text);
      if (!sanitized.includes("\n")) {
        currentLine.push({ text: sanitized, style: span.style });
      } else {
        const parts = sanitized.split("\n");
        for (let i = 0; i < parts.length; i++) {
          const part = parts[i] ?? "";
          if (part.length > 0 || i < parts.length - 1) {
            currentLine.push({ text: part, style: span.style });
          }
          if (i < parts.length - 1) {
            flattened.push(currentLine);
            currentLine = [];
          }
        }
      }
    }
    flattened.push(currentLine);
  }

  const truncated = flattened.map((ln) => truncateLine(ln, maxWidth));
  return truncated as Line[];
}

/**
 * Converts an array of Lines (Span[][]) into a plain multi-line string.
 */
export function linesToString(lines: Line[]): string {
  return lines.map((l) => l.map((s) => s.text).join("")).join("\n");
}
