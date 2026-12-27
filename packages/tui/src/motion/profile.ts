import type { RendererCaps } from "../renderer/interface.js";

/** `ui.motion`: how much the UI moves. "off" draws nothing that changes by itself. */
export type MotionMode = "full" | "reduced" | "off";

/** Everything a component or the app needs to know to animate (or not). */
export interface MotionProfile {
  mode: MotionMode;
  /** Spinner glyph set: braille dots, ASCII line, one still glyph, or none at all. */
  spinner: "dots" | "line" | "static" | "none";
  /** Milliseconds per spinner frame. */
  spinnerMs: number;
  /** Label shimmer: smooth gray ramp (truecolor), 3 grays (256) or none. */
  shimmer: "truecolor" | "256" | "none";
  /** Streaming text: paced with catch-up, only coalesced (flush every `coalesceMs`), or as it arrives. */
  pacing: "adaptive" | "coalesce" | "none";
  coalesceMs: number;
  /** New cards fade in (truecolor only). */
  fade: boolean;
  /** Finished tool glyph flashes: colour ramp, bold only, or nothing. */
  flash: "color" | "bold" | "none";
  /** Long tool rows: a scanner bar (colour), a spinner, or nothing. */
  scanner: "bar" | "spinner" | "none";
  /** Milliseconds without a stream event before the label says "Still working…". */
  stallMs: number;
  /** Over SSH or another slow link: fewer, cheaper updates. */
  slow: boolean;
  /** The elapsed counter updates once a second (a counter is information, not animation). False for linear output. */
  liveTimer: boolean;
  /** Why the mode is not "full" (for diagnostics and tests). */
  reason?: string | undefined;
}

export interface MotionInputs {
  /** `ui.motion`. */
  setting?: MotionMode | undefined;
  /** Legacy `ui.reducedMotion`: true means at most "reduced". */
  legacyReduced?: boolean | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  caps: Pick<RendererCaps, "colorDepth" | "unicode">;
  /** Screen reader mode, or a plain (non-TTY / dumb) renderer: nothing animates. */
  linear?: boolean | undefined;
  /** Terminal is Windows conhost (no good braille, slow redraw). */
  conhost?: boolean | undefined;
}

const RANK: Record<MotionMode, number> = { full: 0, reduced: 1, off: 2 };

function parseMode(v: string | undefined): MotionMode | undefined {
  const s = v?.trim().toLowerCase();
  if (s === "off" || s === "none" || s === "0" || s === "false") return "off";
  if (s === "reduced" || s === "reduce") return "reduced";
  if (s === "full" || s === "on" || s === "1" || s === "true") return "full";
  return undefined;
}

/** The effective motion mode and what each element does in it. Pure: same inputs, same profile. */
export function resolveMotionProfile(inputs: MotionInputs): MotionProfile {
  const env = inputs.env ?? process.env;
  const { caps } = inputs;
  let mode: MotionMode = inputs.setting ?? "full";
  let reason: string | undefined = mode === "full" ? undefined : "ui.motion";
  const force = (next: MotionMode, why: string): void => {
    if (RANK[next] > RANK[mode]) {
      mode = next;
      reason = why;
    }
  };

  const envMode = parseMode(env.RYLOW_MOTION);
  const ssh = Boolean(env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY);
  if (inputs.legacyReduced) force("reduced", "ui.reducedMotion");
  // RYLOW_MOTION=full opts back in over SSH.
  if (ssh && envMode !== "full") force("reduced", "ssh");
  if (envMode === "reduced") force("reduced", "RYLOW_MOTION");
  if (envMode === "off") force("off", "RYLOW_MOTION");
  if (env.NO_MOTION !== undefined && env.NO_MOTION !== "" && env.NO_MOTION !== "0") {
    force("off", "NO_MOTION");
  }
  if (inputs.linear) force("off", "screen reader or plain output");

  const asciiish = caps.unicode !== "full" || inputs.conhost === true;
  const slow = ssh;
  const color = caps.colorDepth;
  const base: MotionProfile = {
    mode,
    spinner: "none",
    spinnerMs: 80,
    shimmer: "none",
    pacing: "none",
    coalesceMs: 30,
    fade: false,
    flash: "none",
    scanner: "none",
    stallMs: 8000,
    slow,
    liveTimer: !inputs.linear,
    reason,
  };
  if (mode === "off") return base;
  if (mode === "reduced") {
    return { ...base, spinner: "static", pacing: "coalesce", coalesceMs: slow ? 60 : 30 };
  }
  return {
    ...base,
    spinner: asciiish ? "line" : "dots",
    spinnerMs: asciiish ? (slow ? 150 : 130) : slow ? 120 : 80,
    shimmer: color === 24 ? "truecolor" : color === 8 ? "256" : "none",
    pacing: "adaptive",
    fade: color === 24,
    flash: color >= 8 ? "color" : color === 4 ? "bold" : "none",
    scanner: color >= 8 ? "bar" : "spinner",
  };
}

/** Motion that does nothing: the profile of tests and plain output. */
export const MOTION_OFF: MotionProfile = resolveMotionProfile({
  setting: "off",
  env: {},
  caps: { colorDepth: 0, unicode: "ascii" },
});

export function easeOutCubic(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return 1 - (1 - x) ** 3;
}
