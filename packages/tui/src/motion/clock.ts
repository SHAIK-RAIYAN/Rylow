/**
 * The one animation clock. Every moving thing in the UI registers here; there
 * is no other timer for animation. A single setTimeout chain is armed only
 * while at least one animation can run, so an idle UI owns zero timers and
 * writes zero bytes. Each wake-up advances every due animation and asks for
 * one render.
 */

export interface Animation {
  id: string;
  /** Milliseconds between ticks (the clock never goes below 16 ms or the maxFps period). */
  intervalMs: number;
  /**
   * Advance the animation to `now`. Return false when nothing visible changed
   * (no render is requested for that tick); anything else means "redraw".
   */
  tick(now: number): boolean | undefined;
  /** Delay until the next tick, when it is not a fixed interval (a timer aligned to whole seconds). */
  nextDelay?(now: number): number;
  /**
   * Essential animations (stream pacing) keep running while paused for blur or
   * waiting; decorative ones stop until resumed.
   */
  essential?: boolean | undefined;
  /** False while the animated element is scrolled out of view: the clock then only polls slowly. */
  visible?(): boolean;
}

export interface ClockOptions {
  /** Called once per wake-up in which something changed. */
  render(): void;
  /** Monotonic milliseconds. Default `performance.now()`. */
  now?: (() => number) | undefined;
  setTimer?: ((fn: () => void, ms: number) => unknown) | undefined;
  clearTimer?: ((handle: unknown) => void) | undefined;
  /** `ui.maxFps`: no more than this many wake-ups per second. */
  maxFps?: number | undefined;
  /** False while stdout is backed up: the wake-up is skipped and tried again shortly. */
  canWrite?: (() => boolean) | undefined;
}

export const MIN_TICK_MS = 16;
/** How often a scrolled-out animation re-checks that it is visible. */
export const OFFSCREEN_POLL_MS = 250;
/** Retry delay while stdout is backed up. */
const BACKPRESSURE_RETRY_MS = 100;

interface Entry {
  anim: Animation;
  nextAt: number;
}

export class AnimationClock {
  private readonly entries = new Map<string, Entry>();
  private readonly reasons = new Set<string>();
  private timer: unknown;
  private timerAt = 0;
  private readonly renderFn: () => void;
  private readonly nowFn: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;
  private readonly canWrite: () => boolean;
  private minGap: number;
  private disposed = false;
  /** Wake-ups that asked for a render so far (tests and budgets). */
  ticks = 0;

  constructor(opts: ClockOptions) {
    this.renderFn = opts.render;
    this.nowFn = opts.now ?? (() => performance.now());
    this.setTimer =
      opts.setTimer ??
      ((fn, ms) => {
        const t = setTimeout(fn, ms);
        t.unref?.();
        return t;
      });
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout));
    this.canWrite = opts.canWrite ?? (() => true);
    this.minGap = AnimationClock.gapFor(opts.maxFps);
  }

  private static gapFor(maxFps: number | undefined): number {
    return Math.max(MIN_TICK_MS, maxFps && maxFps > 0 ? Math.floor(1000 / maxFps) : 0);
  }

  now(): number {
    return this.nowFn();
  }

  setMaxFps(maxFps: number | undefined): void {
    this.minGap = AnimationClock.gapFor(maxFps);
    this.schedule();
  }

  /** Adds (or replaces) an animation; the first tick comes one interval later. */
  start(anim: Animation): void {
    if (this.disposed) return;
    const now = this.nowFn();
    this.entries.set(anim.id, { anim, nextAt: now + this.delayOf(anim, now) });
    this.schedule();
  }

  stop(id: string): void {
    this.entries.delete(id);
    if (this.entries.size === 0) this.disarm();
    else this.schedule();
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  /** Number of registered animations (paused or not). */
  get size(): number {
    return this.entries.size;
  }

  /** True while a timer is armed. Zero when idle or fully paused. */
  get armed(): boolean {
    return this.timer !== undefined;
  }

  /** Stops decorative animations for `reason` (blur, waiting for the user). Idempotent. */
  pause(reason: string): void {
    if (this.reasons.has(reason)) return;
    this.reasons.add(reason);
    this.schedule();
  }

  resume(reason: string): void {
    if (!this.reasons.delete(reason)) return;
    // Resumed animations tick one gap from now, never a burst of missed frames.
    const now = this.nowFn();
    for (const e of this.entries.values()) e.nextAt = Math.max(e.nextAt, now + this.minGap);
    this.schedule();
  }

  get paused(): boolean {
    return this.reasons.size > 0;
  }

  /** Re-evaluates what to wait for (after scrolling, focus or settings changes). */
  wake(): void {
    this.schedule();
  }

  dispose(): void {
    this.disposed = true;
    this.entries.clear();
    this.disarm();
  }

  private delayOf(anim: Animation, now: number): number {
    const d = anim.nextDelay ? anim.nextDelay(now) : anim.intervalMs;
    return Math.max(MIN_TICK_MS, d);
  }

  private runnable(e: Entry): boolean {
    return !this.paused || e.anim.essential === true;
  }

  private disarm(): void {
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
  }

  /** Arms the single timer for the soonest runnable animation, or none. */
  private schedule(): void {
    if (this.disposed) return;
    let soonest = Number.POSITIVE_INFINITY;
    for (const e of this.entries.values()) {
      if (this.runnable(e) && e.nextAt < soonest) soonest = e.nextAt;
    }
    if (soonest === Number.POSITIVE_INFINITY) {
      this.disarm();
      return;
    }
    const now = this.nowFn();
    const delay = Math.max(this.minGap, Math.ceil(soonest - now));
    const at = now + delay;
    // An armed timer that fires no later than needed stays.
    if (this.timer !== undefined) {
      if (this.timerAt <= at) return;
      this.disarm();
    }
    this.timerAt = at;
    this.timer = this.setTimer(() => this.fire(), delay);
  }

  private fire(): void {
    this.timer = undefined;
    if (this.disposed) return;
    if (!this.canWrite()) {
      this.timerAt = this.nowFn() + BACKPRESSURE_RETRY_MS;
      this.timer = this.setTimer(() => this.fire(), BACKPRESSURE_RETRY_MS);
      return;
    }
    const now = this.nowFn();
    let changed = false;
    // A throwing tick or render must not end the timer chain: the clock re-arms either way
    // (a failing animation is retried at its next interval, the error still surfaces).
    try {
      for (const e of [...this.entries.values()]) {
        if (e.nextAt > now + 1 || !this.runnable(e)) continue;
        if (e.anim.visible && !e.anim.visible()) {
          e.nextAt = now + OFFSCREEN_POLL_MS;
          continue;
        }
        try {
          if (e.anim.tick(now) !== false) changed = true;
        } finally {
          // Still registered (a tick may stop itself): schedule the next one from now, so a
          // late wake-up skips frames instead of bursting.
          if (this.entries.get(e.anim.id) === e) e.nextAt = now + this.delayOf(e.anim, now);
        }
      }
      if (changed) {
        this.ticks += 1;
        this.renderFn();
      }
    } finally {
      this.schedule();
    }
  }
}
