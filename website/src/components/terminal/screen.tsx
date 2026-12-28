import type { CSSProperties, ReactNode } from "react";

export type Run = { t: string; fg?: string; bg?: string; b?: 1; d?: 1; i?: 1; u?: 1 };
export type Frame = { cols: number; rows: number; lines: Run[][] };

/** The Rylow theme grounds the frames were captured with (packages/tui themes). */
export const TERMINAL_THEME = {
  dark: { bg: "#0f1117", fg: "#e6e8ee" },
  light: { bg: "#f9fafc", fg: "#1a1d24" },
} as const;

function runStyle(r: Run): CSSProperties | undefined {
  if (!r.fg && !r.bg && !r.b && !r.d && !r.i && !r.u) return undefined;
  const s: CSSProperties = {};
  if (r.fg && r.fg[0] === "#") s.color = r.fg;
  if (r.bg && r.bg[0] === "#") s.backgroundColor = r.bg;
  if (r.b) s.fontWeight = 600;
  if (r.d) s.opacity = 0.62;
  if (r.i) s.fontStyle = "italic";
  if (r.u) s.textDecoration = "underline";
  return s;
}

// Box-drawing and block characters are drawn by CSS (terminal.css) so lines meet across rows
// and block letters have no gaps; any other non-ASCII glyph sits in a fixed 1ch cell so a
// fallback font can never shift the grid.
const DRAWN: Record<string, string> = {
  "─": "h",
  "━": "h",
  "│": "v",
  "┃": "v",
  "╭": "tl",
  "╮": "tr",
  "╰": "bl",
  "╯": "br",
  "┌": "tl sq",
  "┐": "tr sq",
  "└": "bl sq",
  "┘": "br sq",
  "├": "v vr",
  "┤": "v vl",
  "┬": "h hd",
  "┴": "h hu",
  "┼": "h v",
  "⎿": "elbow",
  "█": "full",
  "▀": "top",
  "▄": "bot",
  "▌": "left",
  "▐": "right",
};

const RUNNABLE = new Set(["─", "━", "█", "▀", "▄"]);

function cells(text: string): ReactNode {
  // Fast path: plain ASCII runs stay one text node.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matches the printable ASCII range
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const out: ReactNode[] = [];
  let ascii = "";
  let k = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x20 && code <= 0x7e) {
      ascii += ch;
      continue;
    }
    if (ascii) {
      out.push(ascii);
      ascii = "";
    }
    const drawn = DRAWN[ch];
    // A run of the same horizontal glyph (─ █ ▀ ▄) draws as one cell n wide: same pixels, far
    // fewer elements to hydrate and lay out.
    if (drawn && RUNNABLE.has(ch) && out.length && (out[out.length - 1] as { props?: { "data-ch"?: string } })?.props?.["data-ch"] === ch) {
      const prev = out.pop() as React.ReactElement<{ style?: { width: string }; "data-n": number }>;
      const n = prev.props["data-n"] + 1;
      out.push(<span key={prev.key} className={`tc tc-d ${drawn}`} data-ch={ch} data-n={n} style={{ width: `${n}ch` }} />);
      continue;
    }
    out.push(
      drawn ? (
        <span key={k++} className={`tc tc-d ${drawn}`} data-ch={RUNNABLE.has(ch) ? ch : undefined} data-n={1} />
      ) : (
        <span key={k++} className="tc">
          {ch}
        </span>
      ),
    );
  }
  if (ascii) out.push(ascii);
  return out;
}

/** The runs of one row cut to columns [from, from + count), splitting runs at the edges. */
function sliceRow(row: Run[], from: number, count: number): Run[] {
  const out: Run[] = [];
  let x = 0;
  const end = from + count;
  for (const r of row) {
    const chars = Array.from(r.t);
    const a = Math.max(from, x);
    const b = Math.min(end, x + chars.length);
    if (b > a) out.push({ ...r, t: chars.slice(a - x, b - x).join("") });
    x += chars.length;
    if (x >= end) break;
  }
  return out;
}

/**
 * One captured Rylow screen: a character grid of colour runs, exactly as the CLI drew it.
 * Cells are 1ch × 1.25em; size comes from --term-size so the frame never reflows.
 */
export function Screen({
  frame,
  theme,
  className = "",
  rows,
  fromRow = 0,
  fromCol = 0,
  cols,
  style,
  ground,
}: {
  frame: Frame;
  theme: "dark" | "light";
  /** Overrides the theme ground (frames captured in other Rylow themes). */
  ground?: { bg: string; fg: string };
  className?: string;
  /** Show only this many rows (from fromRow). */
  rows?: number;
  fromRow?: number;
  /** Show only this many columns (from fromCol): a crop for narrow layouts. */
  cols?: number;
  fromCol?: number;
  style?: CSSProperties;
}) {
  const t = ground ?? TERMINAL_THEME[theme];
  const sliced = frame.lines.slice(fromRow, rows ? fromRow + rows : undefined);
  const lines = cols ? sliced.map((row) => sliceRow(row, fromCol, cols)) : sliced;
  return (
    <div
      className={`term-screen ${className}`}
      style={{ "--term-cols": cols ?? frame.cols, background: t.bg, color: t.fg, ...style } as CSSProperties}
      aria-hidden="true"
    >
      {lines.map((row, y) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional and never reorder
        <div key={y} className="term-row">
          {row.map((r, x) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: runs are positional and never reorder
            <span key={x} style={runStyle(r)}>
              {cells(r.t)}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}
