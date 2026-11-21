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
