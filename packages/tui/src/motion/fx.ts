import type { Line, StyledSpan } from "../renderer/interface.js";
import { easeOutCubic, type MotionProfile } from "./profile.js";

/**
 * Pure effect builders: each returns styled spans for one moment. Colours are
 * expressed as `mix:`/`fade:` style references (see ThemeResolver), quantized to
 * a few levels so that neighbouring cells share a style and fewer escape
 * sequences reach the terminal.
 */

/** Per-render animation state, carried in RenderCtx.fx. */
export interface FxState {
  /** Shimmer position (steps since the row appeared). */
  shimmerStep?: number | undefined;
  /** 0..1 slide of the label colour toward the warning colour (stalled). */
  stall?: number | undefined;
  /** Scanner position (steps). */
  scanStep?: number | undefined;
  /** 0 (bright) .. 1 (settled): a finished tool glyph easing to its colour. */
  flash?: number | undefined;
}

const SHIMMER_BAND = 3;
const SHIMMER_PAD = 10;
/** Quantization of the shimmer ramp: 8 levels in truecolor, 3 in 256 colors. */
export const SHIMMER_LEVELS_TRUECOLOR = 8;
export const SHIMMER_LEVELS_256 = 3;

/** Raised cosine intensity 0..1 of the band centred on `pos`, at column `i`. */
export function shimmerIntensity(i: number, pos: number): number {
  const d = Math.abs(i - pos);
  return d < SHIMMER_BAND ? 0.5 * (1 + Math.cos((Math.PI * d) / SHIMMER_BAND)) : 0;
}

/** Steps in one sweep of a label of `len` cells (the band enters and leaves with padding). */
export function shimmerPeriod(len: number): number {
  return len + 2 * SHIMMER_PAD;
}

function pushRun(out: StyledSpan[], text: string, style: string): void {
  const last = out[out.length - 1];
  if (last && last.style === style) last.text += text;
  else out.push({ text, style });
}

/**
 * The label with a bright band sweeping left to right. Cells outside the band
 * keep `base`; the band mixes toward `hi`. Adjacent cells with the same level
 * merge into one span.
 */
export function shimmerSpans(
  label: string,
  step: number,
  profile: Pick<MotionProfile, "shimmer">,
  base = "text.muted",
  hi = "text",
): StyledSpan[] {
  if (profile.shimmer === "none" || label.length === 0) return [{ text: label, style: base }];
  const levels = profile.shimmer === "256" ? SHIMMER_LEVELS_256 : SHIMMER_LEVELS_TRUECOLOR;
  const cells = [...label];
  const period = shimmerPeriod(cells.length);
  const pos = (Math.max(0, Math.floor(step)) % period) - SHIMMER_PAD;
  const out: StyledSpan[] = [];
  const top = levels - 1;
  for (let i = 0; i < cells.length; i++) {
    const q = Math.round(shimmerIntensity(i, pos) * top);
    pushRun(out, cells[i] as string, q === 0 ? base : `mix:${base}>${hi}@${q}/${top}`);
  }
  return out;
}

/** The label drifting to the warning colour: `k` 0..1, 8 levels. */
export function stallStyle(k: number, base = "text.muted", warn = "warning"): string {
  const q = Math.round(Math.min(1, Math.max(0, k)) * 8);
  return q === 0 ? base : `mix:${base}>${warn}@${q}/8`;
}

/** Exponential approach to 1 per tick: `k += (1 - k) * 0.1`. */
export function stallNext(k: number): number {
  const next = k + (1 - k) * 0.1;
  return next > 0.985 ? 1 : next;
}

export const SCANNER_CELLS = 8;
const SCANNER_HOLD = 3;
const TRAIL = [8, 5, 3, 2];
const SCANNER_REST = 1;

/** Head position of the scanner at `step`: runs across, rests at each end, comes back. */
export function scannerHead(step: number): { pos: number; dir: 1 | -1 } {
  const n = SCANNER_CELLS;
  const half = n + SCANNER_HOLD;
  const f = Math.max(0, Math.floor(step)) % (2 * half);
  if (f < n) return { pos: f, dir: 1 };
  if (f < half) return { pos: n - 1, dir: 1 };
  if (f < half + n) return { pos: n - 1 - (f - half), dir: -1 };
  return { pos: 0, dir: -1 };
}

/**
 * An indeterminate 8-cell bar: a bright head with a fading trail, bouncing.
 * `accent` is the colour of the head, `rest` of the idle cells.
 */
export function scannerSpans(
  step: number,
  ascii: boolean,
  accent = "tool.running",
  rest = "text.subtle",
): StyledSpan[] {
  const { pos, dir } = scannerHead(step);
  const on = ascii ? "#" : "■";
  const off = ascii ? "." : "⬝";
  const out: StyledSpan[] = [];
  for (let i = 0; i < SCANNER_CELLS; i++) {
    const behind = dir === 1 ? pos - i : i - pos;
    const level = behind >= 0 && behind < TRAIL.length ? (TRAIL[behind] as number) : SCANNER_REST;
    const lit = behind >= 0 && behind < TRAIL.length;
    pushRun(out, lit ? on : off, `mix:${rest}>${accent}@${level}/8`);
  }
  return out;
}

/** Style of a state glyph `flash` (0 bright .. 1 settled) of the way back from white to its colour. */
export function flashStyle(
  token: string,
  flash: number,
  profile: Pick<MotionProfile, "flash">,
): string {
  if (profile.flash === "none" || flash >= 1) return token;
  if (profile.flash === "bold") return `${token}+text.bold`;
  const q = Math.round(easeOutCubic(flash) * 8);
  return q >= 8 ? token : `mix:text>${token}@${q}/8+text.bold`;
}

/** Levels of a fade-in at `elapsedMs` of `durationMs`: 1..8 (never empty), 8 = done. */
export function fadeLevel(elapsedMs: number, durationMs: number): number {
  if (elapsedMs >= durationMs) return 8;
  // Starts a quarter of the way in (about 58 percent), so the first frame is already readable.
  return Math.max(1, Math.round(easeOutCubic(0.25 + 0.75 * (elapsedMs / durationMs)) * 8));
}

/** Every span drawn `level`/8 of the way from the background to its own colour. */
export function fadeLines(lines: Line[], level: number): Line[] {
  if (level >= 8) return lines;
  return lines.map((line) =>
    line.map((span) =>
      span.text.length === 0
        ? span
        : { ...span, style: `fade:${(span.style ?? "text").replaceAll("+", "~")}@${level}/8` },
    ),
  );
}
