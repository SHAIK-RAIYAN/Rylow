import { easeOutCubic } from "../motion/profile.js";
import type { Line, StyledSpan } from "../renderer/interface.js";
import { resolveColorRgb } from "../theme/palette.js";
import type { RenderCtx } from "./types.js";

/**
 * The voice waveform: one small Gaussian bump y = A * exp(-(x - c)^2 / (2 sigma^2)) drawn as a
 * single thin braille line across the full width; its tails slope down to the baseline at both
 * edges, and nothing is drawn below it. It sits above the composer. Everything is a pure function
 * of the wave state (a snapshot taken by the animation clock's tick) and the render context: no
 * timers, no Date.now, no Math.random. The same state and context always give the same rows.
 *
 * Motion: the bump rests at about 40% of the height and breathes slowly; speaking lifts it
 * toward 100% following the smoothed voice level and widens it a little. The peak centre
 * drifts a couple of percent so it feels alive.
 *
 * Choreography (full motion):
 * - Appear (~420 ms): the line draws outward from the centre while its colour fades in from the
 *   background (240 ms), then the bump rises to its height with a small overshoot (180 ms).
 * - Release: the bump eases into the line (200 ms) and a soft highlight travels along it for as
 *   long as the text is finalized (at least 250 ms, so it is seen even when the text is instant).
 * - Disappear: the line retracts toward the centre while fading to the background (220 ms,
 *   160 ms on cancel). The rows stay reserved until it is over, so the layout changes once.
 * - Starting again during the exit reverses from the current state into the appear.
 */

export const WAVE_ATTACK_MS = 40;
export const WAVE_RELEASE_MS = 250;
export const WAVE_LINE_MS = 240;
export const WAVE_RISE_MS = 180;
export const WAVE_FLATTEN_MS = 200;
export const WAVE_MIN_TRANSCRIBE_MS = 250;
export const WAVE_EXIT_MS = 220;
export const WAVE_CANCEL_MS = 160;
export const WAVE_SWEEP_MS = 900;
/** Resting height of the bump (share of the full height) and its breathing swing. */
export const WAVE_REST = 0.4;
export const WAVE_BREATH = 0.05;
export const WAVE_BREATH_HZ = 0.4;
/** Peak drift: share of the width, and how fast. */
export const WAVE_DRIFT = 0.02;
export const WAVE_DRIFT_HZ = 0.11;
/** Gaussian sigma as a share of the width at rest, and how much wider at full voice (+15%). */
export const WAVE_SIGMA = 0.11;
export const WAVE_SIGMA_SWELL = 0.15;
/** Reduced mode: height steps change at most this often. */
export const WAVE_REDUCED_HOLD_MS = 250;
/** Brightness steps of the gradient (0 = dimmest tail, 8 = the peak). */
export const WAVE_STEPS = 8;
const GRADIENT_STEPS = WAVE_STEPS;
/** easeOutBack with c1 = 1.3 overshoots by about 6% and settles exactly. */
const BACK_C1 = 1.3;

export type WaveStage = "live" | "finalizing" | "closing";

export interface WaveState {
  /** full: animated; reduced: a still bump whose height follows the level in 3 steps. */
  mode: "full" | "reduced";
  stage: WaveStage;
  startedAt: number;
  /** When the current stage began. */
  stageAt: number;
  /** The time of the last tick (ms, the motion clock's monotonic time). */
  t: number;
  /** The smoothed voice level, 0..1. */
  follower: number;
  fedAt: number;
  /** Bump height (0..1 of the full height) when the stage began: finalizing and closing start here. */
  ampAt: number;
  /** Live stage: how much of the line was already drawn and the bump already risen when it began. */
  fromLine: number;
  fromBump: number;
  /** Closing: duration, and whether it is a cancel (the hint says "Cancelled"). */
  exitMs: number;
  cancelled: boolean;
  /** Finalizing: the exit begins at this time (the minimum transcribing time is not over yet). */
  closeAt: number | undefined;
  /** Reduced mode: the current step (0, 0.5 or 1) and when it last changed. */
  level: number;
  levelAt: number;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const easeInCubic = (t: number): number => clamp01(t) ** 3;
const easeInOutCubic = (t: number): number => {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
};
export function easeOutBack(t: number): number {
  const x = clamp01(t) - 1;
  return 1 + (BACK_C1 + 1) * x ** 3 + BACK_C1 * x ** 2;
}

/** One step of the attack/release follower: `dtMs` after `prev`, the raw level is `raw`. */
export function followLevel(prev: number, raw: number, dtMs: number): number {
  const tau = raw > prev ? WAVE_ATTACK_MS : WAVE_RELEASE_MS;
  const k = 1 - Math.exp(-Math.max(0, dtMs) / tau);
  return prev + (clamp01(raw) - prev) * k;
}

export function createWave(now: number, mode: "full" | "reduced" = "full"): WaveState {
  return {
    mode,
    stage: "live",
    startedAt: now,
    stageAt: now,
    t: now,
    follower: 0,
    fedAt: now,
    ampAt: 0,
    fromLine: mode === "full" ? 0 : 1,
    fromBump: mode === "full" ? 0 : 1,
    exitMs: WAVE_EXIT_MS,
    cancelled: false,
    closeAt: undefined,
    level: 0,
    levelAt: now - WAVE_REDUCED_HOLD_MS,
  };
}

/** Feeds the raw loudness (0..1) at `now`. */
export function waveFeed(s: WaveState, raw: number, now: number): void {
  if (s.stage === "live") {
    if (s.mode === "full") s.follower = followLevel(s.follower, raw, now - s.fedAt);
    else {
      const v = Math.sqrt(clamp01(raw));
      const step = v > 0.66 ? 1 : v > 0.33 ? 0.5 : 0;
      if (step !== s.level && now - s.levelAt >= WAVE_REDUCED_HOLD_MS) {
        s.level = step;
        s.levelAt = now;
      }
    }
  }
  s.fedAt = now;
  waveAdvance(s, now);
}

/** Moves the clock; a pending exit (after the minimum transcribing time) begins on time. */
export function waveAdvance(s: WaveState, now: number): void {
  s.t = now;
  if (s.stage === "finalizing" && s.closeAt !== undefined && now >= s.closeAt) {
    const at = s.closeAt;
    s.closeAt = undefined;
    s.t = at;
    startExit(s, at, false);
    s.t = now;
  }
}

/** Share of the line drawn (and of its colour faded in), from the centre outwards. */
export function waveLine(s: WaveState): number {
  if (s.mode === "reduced") return 1;
  const age = s.t - s.stageAt;
  if (s.stage !== "closing") {
    // Live and finalizing: a release before the line is fully drawn lets it finish drawing.
    const dur = WAVE_LINE_MS * (1 - s.fromLine);
    return dur <= 0 ? 1 : s.fromLine + (1 - s.fromLine) * easeOutCubic(age / dur);
  }
  if (s.stage === "closing") return s.fromLine * (1 - easeInCubic(age / s.exitMs));
  return 1;
}

/** How far the bump has risen (live stage; 1 plus a small overshoot while settling). */
function bumpRise(s: WaveState): number {
  if (s.mode === "reduced") return 1;
  const lineDur = WAVE_LINE_MS * (1 - s.fromLine);
  const age = s.t - s.stageAt - lineDur;
  if (age <= 0) return s.fromBump;
  return s.fromBump + (1 - s.fromBump) * easeOutBack(age / WAVE_RISE_MS);
}

/** The bump height (0..1 of the full height) at the state's time. */
export function waveAmp(s: WaveState): number {
  const age = s.t - s.stageAt;
  if (s.stage === "finalizing") {
    return s.mode === "reduced" ? 0 : s.ampAt * (1 - easeInOutCubic(age / WAVE_FLATTEN_MS));
  }
  if (s.stage === "closing") return s.ampAt * (1 - easeInOutCubic(age / s.exitMs));
  if (s.mode === "reduced") return WAVE_REST + (1 - WAVE_REST) * s.level;
  const voice = Math.sqrt(clamp01(s.follower));
  const idle = WAVE_REST + WAVE_BREATH * Math.sin(2 * Math.PI * WAVE_BREATH_HZ * (s.t / 1000));
  return clamp01((idle + (1 - idle) * voice) * bumpRise(s));
}

export function waveFinalize(s: WaveState, now: number): void {
  if (s.stage !== "live") return;
  s.t = now;
  s.ampAt = waveAmp(s);
  s.fromLine = waveLine(s);
  s.stage = "finalizing";
  s.stageAt = now;
  s.closeAt = undefined;
}

function startExit(s: WaveState, at: number, cancelled: boolean): void {
  s.ampAt = waveAmp(s);
  s.fromLine = waveLine(s);
  s.stage = "closing";
  s.stageAt = at;
  s.cancelled = cancelled;
  s.exitMs = cancelled ? WAVE_CANCEL_MS : WAVE_EXIT_MS;
  s.closeAt = undefined;
}

/**
 * Begins the exit. After a normal finish it waits out the minimum transcribing time first;
 * a cancel leaves at once and faster.
 */
export function waveClose(s: WaveState, now: number, cancelled = false): void {
  s.t = now;
  if (s.stage === "closing") return;
  if (s.stage === "finalizing" && !cancelled && now - s.stageAt < WAVE_MIN_TRANSCRIBE_MS) {
    s.closeAt = s.stageAt + WAVE_MIN_TRANSCRIBE_MS;
    return;
  }
  startExit(s, now, cancelled);
}

/** Listening starts again while the wave leaves: the appear continues from what is on screen. */
export function waveRestart(s: WaveState, now: number): void {
  s.t = now;
  const line = waveLine(s);
  const bump = clamp01(waveAmp(s) / WAVE_REST);
  s.stage = "live";
  s.stageAt = now;
  s.fromLine = line;
  s.fromBump = bump;
  s.follower = 0;
  s.fedAt = now;
  s.cancelled = false;
  s.closeAt = undefined;
}

/** The exit is over: the rows can go. */
export function waveDone(s: WaveState): boolean {
  if (s.stage !== "closing") return false;
  return s.mode === "reduced" || s.t - s.stageAt >= s.exitMs;
}

/** What the hint row says while the wave is on screen. */
export function waveLabel(s: WaveState): "listening" | "transcribing" | "cancelled" {
  if (s.stage === "live") return "listening";
  if (s.stage === "closing" && s.cancelled) return "cancelled";
  return "transcribing";
}

/**
 * Rows of the wave: 2, 1 at 50 columns or fewer, none in a terminal shorter than 12 rows (the
 * hint row alone is left). Growing the window back brings the wave back, mid-animation.
 */
export function waveRows(
  ctx: Pick<RenderCtx, "width" | "rows">,
  _mode: "full" | "reduced",
): number {
  if (ctx.rows !== undefined && ctx.rows < 12) return 0;
  return ctx.width <= 50 ? 1 : 2;
}

/** Cells the wave spans (the composer width, minus its indent). */
export function waveCells(width: number): number {
  return Math.max(4, width - 4);
}

/**
 * The arch outline as heights in dots above the baseline, one per dot column (-1: not drawn yet).
 * Exposed for tests; `rows` is the number of wave rows (4 dots each).
 */
export function waveHeights(s: WaveState, cells: number, rows: number): number[] {
  const dots = cells * 2;
  const maxRise = rows * 4 - 1;
  const amp = waveAmp(s);
  const { centre, sigma } = waveProfile(s, dots);
  const reveal = waveLine(s);
  const out: number[] = new Array<number>(dots);
  for (let x = 0; x < dots; x++) {
    const px = x + 0.5;
    if (Math.abs(px - dots / 2) > (reveal * dots) / 2) {
      out[x] = -1;
      continue;
    }
    const z = (px - centre) / sigma;
    out[x] = Math.round(amp * maxRise * Math.exp(-(z * z) / 2));
  }
  return out;
}

/** The bump's centre and sigma, in dot columns, for a wave `dots` dot columns wide. */
export function waveProfile(s: WaveState, dots: number): { centre: number; sigma: number } {
  const voice = s.mode === "reduced" ? s.level : Math.sqrt(clamp01(s.follower));
  const drift =
    s.mode === "reduced" ? 0 : WAVE_DRIFT * Math.sin(2 * Math.PI * WAVE_DRIFT_HZ * (s.t / 1000));
  return {
    centre: dots / 2 + drift * dots,
    sigma: dots * WAVE_SIGMA * (1 + WAVE_SIGMA_SWELL * voice),
  };
}

// Braille dot bits: [dot column in the cell][dot row in the cell, top to bottom].
const BITS = [
  [0x01, 0x02, 0x04, 0x40],
  [0x08, 0x10, 0x20, 0x80],
] as const;

/** Dot heights `lo..hi` covered in column x: its own height and the half-steps to its neighbours. */
function span(h: number[], x: number): [number, number] {
  const me = h[x] as number;
  const l = x > 0 && (h[x - 1] as number) >= 0 ? (h[x - 1] as number) : me;
  const r = x < h.length - 1 && (h[x + 1] as number) >= 0 ? (h[x + 1] as number) : me;
  const a = Math.round((l + me) / 2);
  const b = Math.round((me + r) / 2);
  return [Math.min(me, a, b), Math.max(me, a, b)];
}

function brailleRows(h: number[], cells: number, rows: number): string[] {
  const grid = new Uint8Array(rows * cells);
  const last = rows * 4 - 1;
  for (let x = 0; x < h.length; x++) {
    if ((h[x] as number) < 0) continue;
    const [lo, hi] = span(h, x);
    const cx = x >> 1;
    const col = BITS[x & 1] as readonly number[];
    for (let y = lo; y <= hi; y++) {
      const dr = last - y;
      const i = (dr >> 2) * cells + cx;
      grid[i] = (grid[i] as number) | (col[dr & 3] as number);
    }
  }
  const out: string[] = [];
  for (let r = 0; r < rows; r++) {
    let s = "";
    for (let c = 0; c < cells; c++) {
      const v = grid[r * cells + c] as number;
      s += v === 0 ? " " : String.fromCharCode(0x2800 + v);
    }
    out.push(s);
  }
  return out;
}

const ASCII_RAMP = [".", "-", "'"];

/** ASCII: the curve as "_ . - '" steps (3 per row, _ at the baseline), with / \ | where it is steep. */
function asciiRows(h: number[], cells: number, rows: number): string[] {
  const maxRise = rows * 4 - 1;
  const levels = rows * 3;
  const p: number[] = new Array<number>(cells);
  for (let c = 0; c < cells; c++) {
    const a = h[c * 2] as number;
    const b = h[c * 2 + 1] as number;
    p[c] = a < 0 || b < 0 ? -1 : Math.round(((a + b) / 2 / maxRise) * levels);
  }
  const grid: string[][] = Array.from({ length: rows }, () => new Array<string>(cells).fill(" "));
  const put = (level: number, c: number, ch: string): void => {
    const row = rows - 1 - Math.floor((level - 1) / 3);
    (grid[row] as string[])[c] = ch;
  };
  for (let c = 0; c < cells; c++) {
    const v = p[c] as number;
    if (v < 0) continue;
    if (v === 0) {
      (grid[rows - 1] as string[])[c] = "_";
      continue;
    }
    const prev = c > 0 && (p[c - 1] as number) >= 0 ? (p[c - 1] as number) : v;
    const next = c < cells - 1 && (p[c + 1] as number) >= 0 ? (p[c + 1] as number) : v;
    const lo = Math.min(v, Math.round((prev + v) / 2), Math.round((v + next) / 2));
    const rising = next > prev;
    const topRow = Math.floor((v - 1) / 3);
    for (let row = Math.floor((Math.max(lo, 1) - 1) / 3); row < topRow; row++) {
      (grid[rows - 1 - row] as string[])[c] = rising ? "/" : next < prev ? "\\" : "|";
    }
    put(v, c, ASCII_RAMP[(v - 1) % 3] as string);
  }
  return grid.map((g) => g.join(""));
}

/** True when the theme draws dark text on a light background (decided from the resolved theme). */
export function isLightTheme(theme: RenderCtx["theme"]): boolean {
  const bg = theme.tokens.bg?.bg;
  const rgb = bg ? resolveColorRgb(bg, theme.palette) : null;
  if (rgb) return (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255 > 0.5;
  return theme.appearance === "light";
}

/**
 * The style of a column at brightness step n (0 = dim tail .. 8 = peak). A neutral luminance
 * gradient that follows the theme: truecolor mixes the theme's muted text toward its text colour
 * (bright on dark themes, near-black on light ones); 256 colours use a 3-step gray ramp; 16
 * colours white (black on light themes) with bright black for the tails; none without colour.
 */
export function waveStepStyle(n: number, depth: number, light: boolean): string | undefined {
  if (depth === 0) return undefined;
  if (depth <= 4) return n >= 4 ? (light ? "fg=black" : "fg=white") : "fg=brightBlack";
  if (depth === 8) {
    const lvl = n >= 6 ? 2 : n >= 3 ? 1 : 0;
    // xterm grays 255/250/244 on dark themes, 232/238/245 on light ones.
    return (
      light
        ? ["fg=#8a8a8a", "fg=#444444", "fg=#080808"]
        : ["fg=#808080", "fg=#bcbcbc", "fg=#eeeeee"]
    )[lvl];
  }
  if (n >= WAVE_STEPS) return "text";
  if (n <= 0) return "text.muted";
  return `mix:text.muted>text@${n}/${WAVE_STEPS}`;
}

/** A gradient style drawn \`f\` (0..1) of the way from the background: the appear and exit fades. */
function fadedStep(style: string | undefined, f: number, depth: number): string | undefined {
  if (style === undefined || f >= 0.999 || depth <= 4) return style;
  const steps = depth === 8 ? 3 : GRADIENT_STEPS;
  return `fade:${style}@${Math.round(f * steps)}/${steps}`;
}

/** Spans of one row: each column at its step (brightest at the peak), equal neighbours merged. */
function gradientSpans(
  text: string,
  stepOf: (cell: number) => number,
  depth: number,
  light: boolean,
  fade: number,
): StyledSpan[] {
  const lead = 2;
  const out: StyledSpan[] = [];
  const push = (t: string, style: string | undefined): void => {
    const last = out[out.length - 1];
    if (last && last.style === style) last.text += t;
    else out.push(style ? { text: t, style } : { text: t });
  };
  let current: string | undefined;
  const cells = [...text];
  for (let i = 0; i < cells.length; i++) {
    const ch = cells[i] as string;
    if (i < lead) {
      push(ch, undefined);
      continue;
    }
    // Blank cells carry the colour of the run they sit in (no escape for a space).
    if (ch !== " ") current = fadedStep(waveStepStyle(stepOf(i - lead), depth, light), fade, depth);
    push(ch, current);
  }
  return out;
}

/** The flat line while finalizing: a dim line with a brighter band travelling left to right. */
function sweepSpans(text: string, s: WaveState, depth: number, light: boolean): StyledSpan[] {
  const age = s.t - s.stageAt;
  const half = 8;
  const travel = [...text].length + 2 * half;
  const pos = ((age % WAVE_SWEEP_MS) / WAVE_SWEEP_MS) * travel - half;
  const stepOf = (cell: number): number => {
    const d = Math.abs(cell - pos);
    const k = d < half ? 0.5 * (1 + Math.cos((Math.PI * d) / half)) : 0;
    return [3, 5, 7, 8][Math.round(k * 3)] as number;
  };
  return gradientSpans(text, stepOf, depth, light, 1);
}

/** The wave rows (always `waveRows()` of them while the wave exists, so the layout does not jump). */
export function renderVoiceWave(s: WaveState, ctx: RenderCtx): Line[] {
  const rows = waveRows(ctx, s.mode);
  if (waveDone(s) || rows === 0) return [];
  const cells = Math.min(waveCells(ctx.width), Math.max(1, ctx.width - 3));
  const heights = waveHeights(s, cells, rows);
  const ascii = ctx.caps.unicode !== "full";
  const body = ascii ? asciiRows(heights, cells, rows) : brailleRows(heights, cells, rows);
  const depth = ctx.caps.colorDepth;
  const light = isLightTheme(ctx.theme);
  const fade = waveLine(s);
  const sweeping = s.stage === "finalizing" && s.mode === "full";
  const { centre, sigma } = waveProfile(s, cells * 2);
  // Brightness by distance from the peak, per cell: symmetric, brightest at the centre.
  const steps: number[] = new Array<number>(cells);
  for (let c = 0; c < cells; c++) {
    const z = (c * 2 + 1 - centre) / sigma;
    steps[c] = Math.round(WAVE_STEPS * Math.exp(-(z * z) / 2));
  }
  return body.map((text, r) => {
    const trimmed = `  ${text}`.replace(/ +$/, "");
    if (depth === 0) return [{ text: trimmed }];
    if (sweeping && r === rows - 1 && trimmed.trim() !== "") {
      return sweepSpans(trimmed, s, depth, light);
    }
    return gradientSpans(trimmed, (c) => steps[c] ?? 0, depth, light, fade);
  });
}

/**
 * A style drawn `k` (0..1) of the way from the background: the hint row fades with the line.
 * Only where colour exists to fade (24 and 256 colours); elsewhere the style is unchanged.
 */
export function fadeStyle(style: string | undefined, k: number, depth: number): string | undefined {
  if (k >= 0.999 || depth <= 4) return style;
  const steps = depth === 8 ? 3 : GRADIENT_STEPS;
  return `fade:${style ?? "text"}@${Math.round(clamp01(k) * steps)}/${steps}`;
}
