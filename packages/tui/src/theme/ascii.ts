import { stringWidth } from "../components/utils.js";

/**
 * Every replacement is one column wide so a line that components already
 * measured, padded and truncated keeps its width (a wider form such as "..."
 * for the ellipsis would push a box border out). Spinner and status glyphs map
 * to the spec fallbacks: + done, x failed, * running.
 */
const ASCII_REPLACEMENTS: [RegExp, string][] = [
  [/┌/g, "+"],
  [/┐/g, "+"],
  [/└/g, "+"],
  [/┘/g, "+"],
  [/├/g, "+"],
  [/┤/g, "+"],
  [/┬/g, "+"],
  [/┴/g, "+"],
  [/┼/g, "+"],
  [/─/g, "-"],
  [/│/g, "|"],
  [/╭/g, "+"],
  [/╮/g, "+"],
  [/╰/g, "+"],
  [/╯/g, "+"],
  [/━/g, "="],
  [/┃/g, "|"],
  [/●/g, "*"],
  [/○/g, "o"],
  [/◐/g, "~"],
  [/✓/g, "+"],
  [/✗/g, "x"],
  [/▲/g, "^"],
  [/▼/g, "v"],
  [/◀/g, "<"],
  [/▶/g, ">"],
  [/…/g, "."],
  [/→/g, ">"],
  [/←/g, "<"],
  [/•/g, "*"],
  [/✔/g, "+"],
  [/✖/g, "x"],
  [/§/g, "#"],
  [/±/g, "+"],
  [/›/g, ">"],
  [/▸/g, ">"],
  [/▾/g, "v"],
  [/·/g, "-"],
  [/−/g, "-"],
  [/[–—]/g, "-"],
  [/⊘/g, "-"],
  [/◆/g, "*"],
  [/⚠/g, "!"],
  [/↻/g, "~"],
  [/↑/g, "^"],
  [/↓/g, "v"],
  [/[⠀-⣿]/g, "*"],
  [/⎿/g, "L"],
  [/✻/g, "*"],
  [/❯/g, ">"],
  [/⏸\uFE0F?/g, "|"],
  [/⏺\uFE0F?/g, "*"],
  [/[“”]/g, '"'],
  [/[‘’]/g, "'"],
];

/**
 * Converts Unicode box-drawing, bullets, spinners, and icons into standard ASCII characters.
 */
export function toAscii(text: string): string {
  if (!text) return "";
  // Plain ASCII has nothing to replace: skip the regex passes (this runs per span per frame).
  if (!/[\u0080-￿]/.test(text)) return text;
  let out = text;
  for (const [re, rep] of ASCII_REPLACEMENTS) {
    // A glyph that took two columns (ambiguous-width symbols) is padded back to
    // its width, so the replacement never shifts the cells after it.
    out = out.replace(re, (m) => {
      const w = stringWidth(m);
      return w > rep.length ? rep + " ".repeat(w - rep.length) : rep;
    });
  }
  return out;
}

/** The ASCII form of every span of a line; each glyph keeps its column width. */
export function lineToAscii<T extends { text: string }>(line: T[]): T[] {
  return line.map((span) => {
    const text = toAscii(span.text);
    return text === span.text ? span : { ...span, text };
  });
}
