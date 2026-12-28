import { shimmerSpans, stallStyle } from "../motion/fx.js";
import type { Line, StyledSpan } from "../renderer/interface.js";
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
export function spinnerGlyph(
  ctx: Pick<RenderCtx, "tick" | "reducedMotion" | "caps" | "motion">,
): string {
  if (ctx.motion) {
    const kind = ctx.motion.spinner;
    if (kind === "none") return "";
    if (kind === "static") return SPINNER_STATIC;
    const frames = kind === "line" ? SPINNER_FRAMES_ASCII : SPINNER_FRAMES_UNICODE;
    const t = Math.max(0, Math.floor(ctx.tick ?? 0));
    return frames[t % frames.length] ?? SPINNER_STATIC;
  }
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
  /** What the user is asked for, default "approval" ("Waiting for approval"). */
  pausedFor?: string | undefined;
  /** Hint after the time, default "esc to interrupt"; "" for none. */
  hint?: string | undefined;
  /** Leave the elapsed time out (the label carries its own countdown, as a retry does). */
  hideTime?: boolean | undefined;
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
 * The status row of a running turn: `✻ Working… 1m 05s · esc to interrupt`.
 * Paused (waiting for the user) it reads `⏸ Waiting for approval · 12s` with
 * the elapsed time frozen. Too narrow: the timer goes first, then the hint,
 * then the label is clipped; the row never overflows.
 */
export function renderSpinnerLine(props: SpinnerLineProps, ctx: RenderCtx): Line {
  const ascii = ctx.caps.unicode === "ascii";
  const time = formatWholeSeconds(props.elapsedMs);
  const max = Math.max(1, ctx.width);
  if (props.paused) {
    const label = `Waiting for ${props.pausedFor ?? "approval"}`;
    const build = (withTime: boolean): Line => [
      { text: `${ascii ? PAUSED_GLYPH_ASCII : PAUSED_GLYPH_UNICODE} `, style: "tool.approval" },
      { text: label, style: "text.muted" },
      ...(withTime ? [{ text: ` ${ascii ? "-" : "·"} ${time}`, style: "text.subtle" }] : []),
    ];
    for (const withTime of [true, false]) {
      const line = build(withTime);
      if (lineWidth(line) <= max) return line;
    }
    return truncateLine(build(false), max);
  }
  let glyph: string;
  if (ctx.motion) {
    // Static: the brand glyph (ASCII: a dot). None: no glyph, the row starts with the label.
    glyph =
      ctx.motion.spinner === "static" && !ascii ? WORKING_FRAMES_UNICODE[0] : spinnerGlyph(ctx);
  } else if (ascii) glyph = spinnerGlyph(ctx);
  else if (ctx.reducedMotion) glyph = WORKING_FRAMES_UNICODE[0];
  else {
    const tick = Math.max(0, Math.floor(ctx.tick ?? 0));
    glyph = WORKING_FRAMES_UNICODE[tick % WORKING_FRAMES_UNICODE.length] ?? "✻";
  }
  const hint = props.hint ?? "esc to interrupt";
  const label = `${props.label ?? "Working"}…`;
  const dot = ascii ? "-" : "·";
  const labelSpans = styledLabel(label, ctx);
  const build = (withTime: boolean, withHint: boolean): Line => [
    ...(glyph ? [{ text: `${glyph} `, style: "spinner" }] : []),
    ...labelSpans,
    ...(withTime && !props.hideTime ? [{ text: ` ${time}`, style: "text.subtle" }] : []),
    ...(withHint && hint ? [{ text: ` ${dot} ${hint}`, style: "text.subtle" }] : []),
  ];
  for (const [t, h] of [
    [true, true],
    [false, true],
    [false, false],
  ] as const) {
    const line = build(t, h);
    if (lineWidth(line) <= max) return line;
  }
  return truncateLine(build(false, false), max);
}

/**
 * The working label: a shimmer band sweeping across it while all is well, or
 * drifting toward the warning colour once the stream went quiet. With neither
 * (reduced motion, 16 colors, NO_COLOR) it is the plain muted label.
 */
function styledLabel(label: string, ctx: RenderCtx): StyledSpan[] {
  const motion = ctx.motion;
  const depth = ctx.caps.colorDepth;
  const stall = ctx.fx?.stall ?? 0;
  if (motion && stall > 0 && depth > 0) {
    // 16 colors: no ramp, a switch once past halfway.
    const style = depth === 4 ? (stall > 0.5 ? "warning" : "text.muted") : stallStyle(stall);
    return [{ text: label, style }];
  }
  if (motion && ctx.fx?.shimmerStep !== undefined && motion.shimmer !== "none" && depth >= 8) {
    return shimmerSpans(label, ctx.fx.shimmerStep, motion);
  }
  return [{ text: label, style: "text.muted" }];
}
