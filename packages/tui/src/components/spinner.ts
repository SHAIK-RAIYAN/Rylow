import type { Line } from "../renderer/interface.js";
import type { RenderCtx } from "./types.js";
import { lineWidth, truncateLine } from "./utils.js";

export const SPINNER_FRAMES_UNICODE = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
export const SPINNER_FRAMES_ASCII = ["|", "/", "-", "\\"] as const;
/** What a spinner shows when motion is off: still, but visibly "busy". */
export const SPINNER_STATIC = "•";

/** Milliseconds between spinner frames (the app ticker uses this interval). */
export const SPINNER_INTERVAL_MS = 80;

/**
 * The spinner glyph for this render. The frame follows `ctx.tick` (the app
 * increments it from a ticker that runs only while work is in progress), so a
 * test that fixes `tick` gets a fixed frame. With reduced motion the glyph
 * never changes.
 */
export function spinnerGlyph(ctx: Pick<RenderCtx, "tick" | "reducedMotion" | "caps">): string {
  if (ctx.reducedMotion) return SPINNER_STATIC;
  const frames = ctx.caps.unicode === "ascii" ? SPINNER_FRAMES_ASCII : SPINNER_FRAMES_UNICODE;
  const tick = Math.max(0, Math.floor(ctx.tick ?? 0));
  return frames[tick % frames.length] ?? SPINNER_STATIC;
}

/** "0.3s", "4.2s", "1m 05s", "1h 02m" for an elapsed time in milliseconds. */
export function formatElapsed(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 60_000) return `${(Math.floor(safe / 100) / 10).toFixed(1)}s`;
  const totalSec = Math.floor(safe / 1000);
  if (totalSec < 3600) {
    return `${Math.floor(totalSec / 60)}m ${String(totalSec % 60).padStart(2, "0")}s`;
  }
  return `${Math.floor(totalSec / 3600)}h ${String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0")}m`;
}

/** Frames of the "working" glyph; it twinkles, one frame per ticker step. */
export const WORKING_FRAMES_UNICODE = ["✻", "✽", "✶", "✳", "✢", "✳", "✶", "✽"] as const;
/** The glyph shown while the agent waits for the user (approval card open). */
export const PAUSED_GLYPH_UNICODE = "⏸";
export const PAUSED_GLYPH_ASCII = "||";

export interface SpinnerLineProps {
  /** What is going on, default "Working". The ellipsis is added. */
  label?: string | undefined;
  /** Elapsed time to show, in ms. While `paused` the caller keeps passing the frozen value. */
  elapsedMs: number;
  /** Waiting for the user: the timer is frozen and the line says so. */
  paused?: boolean | undefined;
  /** What the user is asked for, default "your approval". */
  pausedFor?: string | undefined;
  /** Hint after the time, default "esc to interrupt"; "" for none. */
  hint?: string | undefined;
}

/**
 * Elapsed time of a turn that excludes the time spent waiting for the user.
 * `pausedAt` is set while a pause is running; `pausedTotalMs` is the sum of the
 * pauses that already ended. Feed the result to `SpinnerLineProps.elapsedMs`:
 * the number freezes during a pause and carries on afterwards.
 */
export function activeElapsedMs(opts: {
  startedAt: number;
  now: number;
  pausedAt?: number | undefined;
  pausedTotalMs?: number | undefined;
}): number {
  const end = opts.pausedAt ?? opts.now;
  return Math.max(0, end - opts.startedAt - (opts.pausedTotalMs ?? 0));
}

/** "12s", "1m 05s": whole seconds, for the status of a running turn. */
export function formatWholeSeconds(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}

/**
 * The status row of a running turn: `✻ Working… (12s · esc to interrupt)`.
 * Paused (waiting for the user) it reads `⏸ Waiting for your approval` with
 * the elapsed time frozen in dim text after it.
 */
export function renderSpinnerLine(props: SpinnerLineProps, ctx: RenderCtx): Line {
  const ascii = ctx.caps.unicode === "ascii";
  const time = formatWholeSeconds(props.elapsedMs);
  if (props.paused) {
    const pausedLine: Line = [
      { text: `${ascii ? PAUSED_GLYPH_ASCII : PAUSED_GLYPH_UNICODE} `, style: "tool.approval" },
      { text: `Waiting for ${props.pausedFor ?? "your approval"}`, style: "text.muted" },
      { text: ` (${time})`, style: "text.subtle" },
    ];
    return lineWidth(pausedLine) <= Math.max(1, ctx.width)
      ? pausedLine
      : truncateLine(pausedLine, Math.max(1, ctx.width));
  }
  let glyph: string;
  if (ascii) glyph = spinnerGlyph(ctx);
  else if (ctx.reducedMotion) glyph = WORKING_FRAMES_UNICODE[0];
  else {
    const tick = Math.max(0, Math.floor(ctx.tick ?? 0));
    glyph = WORKING_FRAMES_UNICODE[tick % WORKING_FRAMES_UNICODE.length] ?? "✻";
  }
  const hint = props.hint ?? "esc to interrupt";
  const label = `${props.label ?? "Working"}…`;
  const build = (withHint: boolean, withLabel: boolean): Line => [
    { text: `${glyph} `, style: "spinner" },
    ...(withLabel ? [{ text: label, style: "text.muted" }] : []),
    {
      text: `${withLabel ? " " : ""}(${time}${withHint && hint ? ` · ${hint}` : ""})`,
      style: "text.subtle",
    },
  ];
  // Too narrow: drop the hint, then the label; never overflow the row.
  const max = Math.max(1, ctx.width);
  for (const [h, l] of [
    [true, true],
    [false, true],
    [false, false],
  ] as const) {
    const line = build(h, l);
    if (lineWidth(line) <= max) return line;
  }
  return truncateLine(build(false, false), max);
}
