import type { Line } from "../renderer/interface.js";

// biome-ignore lint/suspicious/noControlCharactersInRegex: standard ANSI escape sequence regex
const ANSI_REGEX = /\x1b\[[0-9;]*m/g;

/**
 * Calculates display width of a string considering wide characters and stripping ANSI.
 */
export function stringWidth(str: string): number {
  if (!str) return 0;
  const clean = str.replace(ANSI_REGEX, "");
  let width = 0;
  for (const char of clean) {
    const code = char.codePointAt(0) ?? 0;
    if (
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1f64f) ||
      (code >= 0x1f900 && code <= 0x1f9ff)
    ) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

/**
 * Calculates total visible width of a Line.
 */
export function lineWidth(line: Line): number {
  return line.reduce((acc, span) => acc + stringWidth(span.text), 0);
}

/**
 * Truncates text in the middle with an ellipsis (...) if it exceeds maxWidth.
 */
export function truncateMiddle(text: string, maxWidth: number): string {
  if (stringWidth(text) <= maxWidth || maxWidth <= 3) return text;
  const half = Math.floor((maxWidth - 3) / 2);
  const head = text.slice(0, half);
  const tail = text.slice(text.length - half);
  return `${head}…${tail}`;
}
