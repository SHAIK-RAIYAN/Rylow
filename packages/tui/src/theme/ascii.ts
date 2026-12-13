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
  [/◐/g, "[.]"],
  [/✓/g, "[v]"],
  [/✗/g, "[x]"],
  [/▲/g, "^"],
  [/▼/g, "v"],
  [/◀/g, "<"],
  [/▶/g, ">"],
  [/…/g, "..."],
  [/→/g, "->"],
  [/←/g, "<-"],
  [/•/g, "*"],
  [/✔/g, "[v]"],
  [/✖/g, "[x]"],
  [/§/g, "#"],
  [/±/g, "+/-"],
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
  [/[“”]/g, '"'],
  [/[‘’]/g, "'"],
];

/**
 * Converts Unicode box-drawing, bullets, spinners, and icons into standard ASCII characters.
 */
export function toAscii(text: string): string {
  if (!text) return "";
  let out = text;
  for (const [re, rep] of ASCII_REPLACEMENTS) {
    out = out.replace(re, rep);
  }
  return out;
}

/** The ASCII form of every span of a line (done before layout so widths stay right). */
export function lineToAscii<T extends { text: string }>(line: T[]): T[] {
  return line.map((span) => {
    const text = toAscii(span.text);
    return text === span.text ? span : { ...span, text };
  });
}
