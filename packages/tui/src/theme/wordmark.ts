import type { Line, StyledSpan } from "../renderer/interface.js";

/**
 * The big RYLOW wordmark: 7-pixel-high letters drawn with half blocks (two pixel
 * rows per text row, so 4 rows), colored left to right from the theme's accent to
 * its second accent. Original lettering, drawn pixel by pixel below.
 */

/** Glyph pixels, one string per pixel row; "#" is on. All letters are 7 wide. */
const GLYPHS: Record<string, readonly string[]> = {
  R: ["######.", "##...##", "##...##", "######.", "##.##..", "##..##.", "##...##"],
  Y: ["##...##", "##...##", ".##.##.", "..###..", "..###..", "..###..", "..###.."],
  L: ["##.....", "##.....", "##.....", "##.....", "##.....", "##.....", "#######"],
  O: [".#####.", "##...##", "##...##", "##...##", "##...##", "##...##", ".#####."],
  W: ["##...##", "##...##", "##...##", "##.#.##", "##.#.##", "#######", ".##.##."],
};

const WORD = "RYLOW";
const GLYPH_WIDTH = 7;
const LETTER_GAP = 2;
const INDENT = 2;
const PIXEL_ROWS = 7;

/** Columns of the big wordmark, with its indent. */
export const WORDMARK_COLUMNS = INDENT + WORD.length * GLYPH_WIDTH + (WORD.length - 1) * LETTER_GAP;
/** Drawing widths below this (a 50-column terminal draws at 49) get the one-line wordmark. */
export const WORDMARK_MIN_COLUMNS = 48;

/** Gradient stops across the word (the style is "mix:accent>accent.secondary@n/STOPS"). */
const STOPS = 16;

export interface WordmarkOptions {
  /** Columns available (the width the block is drawn at). */
  cols: number;
  unicode?: "full" | "basic" | "ascii" | undefined;
  colorDepth?: 0 | 4 | 8 | 24 | undefined;
  /** Compact: the one-line "✻ Rylow" instead of the big letters (ui.banner). */
  compact?: boolean | undefined;
  /** Left to right reveal, 0 (nothing) to 1 (all); the layout never changes. */
  reveal?: number | undefined;
}

/** The pixel rows of the whole word, letters side by side (one string per pixel row). */
function pixelRows(): string[] {
  const rows: string[] = [];
  for (let y = 0; y < PIXEL_ROWS; y++) {
    rows.push(
      [...WORD]
        .map((ch) => (GLYPHS[ch] as readonly string[])[y] as string)
        .join(".".repeat(LETTER_GAP)),
    );
  }
  return rows;
}

/** One text row from two pixel rows: both pixels on, only the upper one, or only the lower one. */
function halfBlockRow(upper: string, lower: string, ascii: boolean): string {
  let out = "";
  for (let x = 0; x < upper.length; x++) {
    const u = upper[x] === "#";
    const l = lower[x] === "#";
    if (ascii) out += u || l ? "#" : " ";
    else out += u && l ? "█" : u ? "▀" : l ? "▄" : " ";
  }
  return out;
}

/** The wordmark as text rows (no indent, no colors); one string per row. */
export function wordmarkText(ascii = false): string[] {
  const px = pixelRows();
  const out: string[] = [];
  for (let y = 0; y < PIXEL_ROWS; y += 2) {
    out.push(halfBlockRow(px[y] as string, px[y + 1] ?? "", ascii));
  }
  return out;
}

/**
 * The wordmark for a terminal `cols` wide: the big letters (4 rows, a blank row
 * below) when they fit, otherwise one line. Truecolor gets the accent gradient
 * (about 16 color bands, not one escape per column); 256 and 16 colors get the
 * solid accent; without colors it is plain text.
 */
export function renderWordmark(options: WordmarkOptions): Line[] {
  const ascii = options.unicode === "ascii";
  const depth = options.colorDepth ?? 24;
  const big = !options.compact && options.cols >= WORDMARK_MIN_COLUMNS;

  if (!big) {
    const mark = ascii ? "*" : "✻";
    const word = "Rylow";
    const text = `${mark} ${word}`;
    if (depth < 24) return [[{ text, style: "accent" }]];
    const spans: StyledSpan[] = [{ text: `${mark} `, style: "accent" }];
    [...word].forEach((ch, i) => {
      spans.push({ text: ch, style: `mix:accent>accent.secondary@${i + 1}/${word.length}` });
    });
    return [spans];
  }

  const rows = wordmarkText(ascii).map((row) => " ".repeat(INDENT) + row);
  const visible =
    options.reveal === undefined
      ? WORDMARK_COLUMNS
      : Math.round(Math.min(1, Math.max(0, options.reveal)) * WORDMARK_COLUMNS);
  const lines: Line[] = rows.map((row): Line => {
    const shown = row.slice(0, visible).padEnd(row.length, " ");
    if (depth < 24) return [{ text: shown, style: "accent" }];
    // Runs of columns that share a gradient stop become one span.
    const spans: StyledSpan[] = [];
    let start = 0;
    const stopOf = (x: number): number =>
      Math.round((Math.max(0, x - INDENT) / (WORDMARK_COLUMNS - INDENT - 1)) * STOPS);
    for (let x = 1; x <= shown.length; x++) {
      if (x === shown.length || stopOf(x) !== stopOf(start)) {
        spans.push({
          text: shown.slice(start, x),
          style: `mix:accent>accent.secondary@${stopOf(start)}/${STOPS}`,
        });
        start = x;
      }
    }
    return spans;
  });
  lines.push([]);
  return lines;
}
