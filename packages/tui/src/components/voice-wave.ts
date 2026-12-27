import { easeOutCubic } from "../motion/profile.js";
import type { Line } from "../renderer/interface.js";
import type { RenderCtx } from "./types.js";

/**
 * The voice waveform: one small Gaussian bump y = A * exp(-(x - c)^2 / (2 sigma^2)) drawn as a
 * single thin braille line across the full width; its tails slope down to the baseline at both
 * edges, and nothing is drawn below it. It sits above the composer. Everything is a pure function of the wave state (a
 * snapshot taken by the animation clock's tick) and the render context: no timers, no Date.now,
 * no Math.random. The same state and context always give the same rows.
 *
 * Motion: the bump rests at about 40% of the height and breathes slowly; speaking lifts it
 * toward 100% following the smoothed voice level and widens it a little. The peak centre
 * drifts a couple of percent so it feels alive. It grows from the centre when listening starts,
 * flattens while the text is finalized (the line then pulses) and collapses to the centre on stop.
 */

export const WAVE_ATTACK_MS = 40;
export const WAVE_RELEASE_MS = 250;
export const WAVE_GROW_MS = 180;
export const WAVE_FLATTEN_MS = 200;
export const WAVE_COLLAPSE_MS = 120;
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
const PULSE_HZ = 0.9;
/** Reduced mode: height steps change at most this often. */
export const WAVE_REDUCED_HOLD_MS = 250;
const GRADIENT_STEPS = 8;

export type WaveStage = "live" | "finalizing" | "closing";

export interface WaveState {
  /** full: animated; reduced: a still arch whose height follows the level in 3 steps. */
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
  /** Arch height (0..1) when the stage began: finalizing and closing start from here. */
  ampAt: number;
  /** Reduced mode: the current step (0, 0.5 or 1) and when it last changed. */
  level: number;
  levelAt: number;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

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
  s.t = now;
}

export function waveAdvance(s: WaveState, now: number): void {
  s.t = now;
}

/** The arch height (0..1 of the full height) at the state's time. */
export function waveAmp(s: WaveState): number {
  const age = s.t - s.stageAt;
  if (s.stage === "finalizing") {
    return s.mode === "reduced" ? 0 : s.ampAt * (1 - easeOutCubic(age / WAVE_FLATTEN_MS));
  }
  if (s.stage === "closing") return s.ampAt;
  if (s.mode === "reduced") return WAVE_REST + (1 - WAVE_REST) * s.level;
  const voice = Math.sqrt(clamp01(s.follower));
  const idle = WAVE_REST + WAVE_BREATH * Math.sin(2 * Math.PI * WAVE_BREATH_HZ * (s.t / 1000));
  return clamp01(idle + (1 - idle) * voice);
}

export function waveFinalize(s: WaveState, now: number): void {
  if (s.stage !== "live") return;
  s.t = now;
  s.ampAt = waveAmp(s);
  s.stage = "finalizing";
  s.stageAt = now;
}

export function waveClose(s: WaveState, now: number): void {
  if (s.stage === "closing") return;
  s.t = now;
  s.ampAt = waveAmp(s);
  s.stage = "closing";
  s.stageAt = now;
}

/** The collapse is over: the rows can go. */
export function waveDone(s: WaveState): boolean {
  if (s.stage !== "closing") return false;
  return s.mode === "reduced" || s.t - s.stageAt >= WAVE_COLLAPSE_MS;
}

/** 0..1 share of the width that is drawn, from the centre outwards. */
export function waveReveal(s: WaveState): number {
  if (s.stage === "live") return easeOutCubic((s.t - s.startedAt) / WAVE_GROW_MS);
  if (s.stage === "closing") return 1 - easeOutCubic((s.t - s.stageAt) / WAVE_COLLAPSE_MS);
  return 1;
}

/** Rows of the wave: 2, or 1 at 50 columns or fewer. */
export function waveRows(
  ctx: Pick<RenderCtx, "width" | "rows">,
  _mode: "full" | "reduced",
): number {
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
  const voice = s.mode === "reduced" ? s.level : Math.sqrt(clamp01(s.follower));
  const sigma = dots * WAVE_SIGMA * (1 + WAVE_SIGMA_SWELL * voice);
  const drift =
    s.mode === "reduced" ? 0 : WAVE_DRIFT * Math.sin(2 * Math.PI * WAVE_DRIFT_HZ * (s.t / 1000));
  const centre = dots / 2 + drift * dots;
  const reveal = waveReveal(s);
  const out: number[] = new Array<number>(dots);
  for (let x = 0; x < dots; x++) {
    const px = x + 0.5;
    if (Math.abs(px - dots / 2) > (reveal * dots) / 2) {
      out[x] = -1;
      continue;
    }
    const z = (px - centre) / sigma;
    const shape = Math.exp(-(z * z) / 2);
    out[x] = Math.round(amp * maxRise * shape);
  }
  return out;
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

/** One style for a whole row: accent at the top, fading toward accent.secondary at the baseline. */
function rowStyle(row: number, rows: number, depth: number, glow: number): string | undefined {
  if (depth === 0) return undefined;
  if (depth <= 4) return "accent";
  const t = (rows === 1 ? 1 : 1 - 0.7 * (row / (rows - 1))) * glow;
  if (depth === 8) {
    const n = Math.round(t * 2);
    return n >= 2 ? "accent" : `mix:accent.secondary>accent@${n}/2`;
  }
  const n = Math.round(t * GRADIENT_STEPS);
  return n >= GRADIENT_STEPS ? "accent" : `mix:accent.secondary>accent@${n}/${GRADIENT_STEPS}`;
}

/** The wave rows (always `waveRows()` of them while the wave exists, so the layout does not jump). */
export function renderVoiceWave(s: WaveState, ctx: RenderCtx): Line[] {
  const rows = waveRows(ctx, s.mode);
  if (waveDone(s)) return [];
  const cells = Math.min(waveCells(ctx.width), Math.max(1, ctx.width - 3));
  const heights = waveHeights(s, cells, rows);
  const ascii = ctx.caps.unicode !== "full";
  const body = ascii ? asciiRows(heights, cells, rows) : brailleRows(heights, cells, rows);
  let glow = 1;
  if (s.stage === "finalizing" && s.mode === "full") {
    const age = s.t - s.stageAt;
    glow = 0.45 + 0.55 * (0.5 - 0.5 * Math.cos(2 * Math.PI * PULSE_HZ * (age / 1000)));
  }
  const depth = ctx.caps.colorDepth;
  return body.map((text, r) => {
    const trimmed = `  ${text}`.replace(/ +$/, "");
    const style = rowStyle(r, rows, depth, glow);
    return [style ? { text: trimmed, style } : { text: trimmed }];
  });
}
