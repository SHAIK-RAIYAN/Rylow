import type { RenderCtx } from "./types.js";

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
