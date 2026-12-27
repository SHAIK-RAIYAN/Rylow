/**
 * Hold Space to talk: a pure state machine with injected timers. Feed it every key event; it says
 * whether the key was used up and, through `onEffect`, what the app must do (remove the spaces
 * that were typed, start, stop).
 *
 * Two ways to know the key is held:
 *  - release reports (kitty keyboard protocol with event types): press, then HOLD_MS later start,
 *    release stops. A tap types its one space when the key comes up.
 *  - key-repeat timing (every other terminal): the first Space types as usual, auto-repeat spaces
 *    arrive less than REPEAT_GAP_MS apart; from the third one on they are held back; when the
 *    key has been down for HOLD_MS the typed spaces are removed and listening starts; it stops
 *    when no repeat arrives for max(150 ms, 2.5 x the repeat interval), at most 400 ms.
 * Normal typing never gets there: a tap is one event, "a b c" has other keys between the
 * spaces, and a double space is never held for a second.
 */

export const HOLD_MS = 1000;
/** Gap between two auto-repeat spaces that still counts as one held key. */
export const REPEAT_GAP_MS = 120;
/** Spaces needed (the press and two repeats) before any is held back. */
export const MIN_SPACES = 3;
const RELEASE_MIN_MS = 150;
const RELEASE_MAX_MS = 400;
/** A kitty terminal that never sends a repeat or release: stop after this long. */
const NO_REPORT_MS = 3000;

export interface HoldKey {
  kind: "press" | "repeat" | "release";
  /** A plain Space: no Ctrl, Alt or Meta. */
  isSpace: boolean;
  /** Reported by the terminal as a kitty key event (so repeat and release are real). */
  kitty: boolean;
}

export type HoldEffect =
  /** Remove this many spaces just before the cursor (only when the composer still ends in them). */
  | { type: "removeSpaces"; count: number }
  /** Type this many spaces at the cursor (the key turned out to be ordinary typing). */
  | { type: "insertSpaces"; count: number }
  | { type: "start"; via: "release" | "repeat" }
  | { type: "stop" }
  /** The terminal sent no key release or repeat for a long time while held. */
  | { type: "unreliable" };

export interface HoldTimers {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export const realTimers: HoldTimers = {
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface HoldOptions {
  onEffect: (effect: HoldEffect) => void;
  /** Asked when a Space would start a hold: false inside popups, selectors, shell mode... */
  canArm: () => boolean;
  holdMs?: number;
  timers?: HoldTimers;
}

type State = "idle" | "armed" | "pressed" | "holding" | "drain";

export class HoldSpace {
  private state: State = "idle";
  private busy = false;
  private mode: "release" | "repeat" = "repeat";
  private count = 0;
  private inserted = 0;
  private swallowed = 0;
  private lastAt = 0;
  private gaps: number[] = [];
  private trusted = false;
  private sawEventSinceStart = false;
  private holdTimer: unknown;
  private gapTimer: unknown;
  private readonly holdMs: number;
  private readonly timers: HoldTimers;

  constructor(private readonly o: HoldOptions) {
    this.holdMs = o.holdMs ?? HOLD_MS;
    this.timers = o.timers ?? realTimers;
  }

  get current(): State {
    return this.state;
  }

  /** True while the key is being held for voice (after the start effect). */
  get holding(): boolean {
    return this.state === "holding";
  }

  /** Another way of listening (Ctrl+Space, /voice) is active: Space types normally. */
  setBusy(busy: boolean): void {
    this.busy = busy;
    if (busy) this.abortWithoutStart();
  }

  /**
   * Hold-to-talk ended from outside (Esc, an error, finished by itself). If Space may still be
   * down, its repeats are swallowed until it comes up.
   */
  end(): void {
    this.clearTimers();
    if (this.state === "holding" || this.state === "pressed") this.enterDrain();
    else if (this.state === "armed") this.abortWithoutStart();
    else if (this.state !== "drain") this.state = "idle";
  }

  /** Drops everything (voice turned off). */
  reset(): void {
    this.clearTimers();
    this.state = "idle";
    this.count = this.inserted = this.swallowed = 0;
    this.gaps = [];
  }

  key(ev: HoldKey): { consumed: boolean } {
    if (!ev.isSpace) return this.otherKey(ev);
    return ev.kitty ? this.kittySpace(ev) : this.timedSpace(ev);
  }

  // ------------------------------------------------------------------------------------------

  private otherKey(ev: HoldKey): { consumed: boolean } {
    if (ev.kind === "release") return { consumed: false };
    switch (this.state) {
      case "armed":
        this.abortWithoutStart();
        break;
      case "pressed":
        this.clearTimers();
        this.state = "idle";
        this.o.onEffect({ type: "insertSpaces", count: 1 });
        break;
      case "holding":
        this.clearTimers();
        this.o.onEffect({ type: "stop" });
        this.enterDrain();
        break;
      default:
        break;
    }
    return { consumed: false };
  }

  private kittySpace(ev: HoldKey): { consumed: boolean } {
    const now = this.timers.now();
    if (ev.kind === "release") {
      switch (this.state) {
        case "pressed":
          this.clearTimers();
          this.state = "idle";
          this.o.onEffect({ type: "insertSpaces", count: 1 });
          break;
        case "holding":
          this.clearTimers();
          this.state = "idle";
          this.o.onEffect({ type: "stop" });
          break;
        case "drain":
          this.clearTimers();
          this.state = "idle";
          break;
        default:
          break;
      }
      return { consumed: true };
    }
    switch (this.state) {
      case "idle": {
        if (ev.kind === "repeat" || this.busy || !this.o.canArm()) return { consumed: false };
        this.state = "pressed";
        this.mode = "release";
        this.trusted = false;
        this.lastAt = now;
        this.holdTimer = this.timers.setTimer(() => this.holdElapsed(), this.holdMs);
        return { consumed: true };
      }
      case "armed":
        // A timed arm and then release reports: treat this as a fresh press.
        this.abortWithoutStart();
        return this.kittySpace(ev);
      case "pressed":
      case "holding":
        if (ev.kind === "repeat") this.trusted = true;
        this.sawEventSinceStart = true;
        this.lastAt = now;
        return { consumed: true };
      default:
        // Draining after a cancel: a new press (not a repeat) is a new keystroke.
        if (ev.kind === "press") {
          this.state = "idle";
          return this.kittySpace(ev);
        }
        return { consumed: true };
    }
  }

  private timedSpace(ev: HoldKey): { consumed: boolean } {
    if (ev.kind === "release") return { consumed: false };
    const now = this.timers.now();
    switch (this.state) {
      case "idle":
        if (this.busy || !this.o.canArm()) return { consumed: false };
        this.arm(now);
        return { consumed: false };
      case "armed": {
        const gap = now - this.lastAt;
        const limit = this.count === 1 ? this.holdMs : REPEAT_GAP_MS;
        if (gap >= limit) {
          // Too slow to be a held key: ordinary typing. This space starts a new arm.
          this.abortWithoutStart();
          if (this.busy || !this.o.canArm()) return { consumed: false };
          this.arm(now);
          return { consumed: false };
        }
        // The delay before the first repeat is the OS setting, not the repeat rate.
        if (this.count > 1) this.noteGap(gap);
        this.count++;
        this.lastAt = now;
        this.armGapTimer();
        if (this.count >= MIN_SPACES) {
          this.swallowed++;
          return { consumed: true };
        }
        this.inserted++;
        return { consumed: false };
      }
      case "holding": {
        this.noteGap(now - this.lastAt);
        this.lastAt = now;
        this.armReleaseTimer();
        return { consumed: true };
      }
      case "drain":
        this.lastAt = now;
        this.armReleaseTimer();
        return { consumed: true };
      default:
        return { consumed: false };
    }
  }

  private arm(now: number): void {
    this.clearTimers();
    this.state = "armed";
    this.mode = "repeat";
    this.count = 1;
    this.inserted = 1;
    this.swallowed = 0;
    this.gaps = [];
    this.lastAt = now;
    this.holdTimer = this.timers.setTimer(() => this.holdElapsed(), this.holdMs);
    this.armGapTimer();
  }

  private holdElapsed(): void {
    this.holdTimer = undefined;
    if (this.state === "pressed") {
      this.state = "holding";
      this.sawEventSinceStart = this.trusted;
      this.o.onEffect({ type: "start", via: "release" });
      if (!this.trusted) {
        this.gapTimer = this.timers.setTimer(() => {
          this.gapTimer = undefined;
          if (this.state === "holding" && !this.sawEventSinceStart) {
            this.o.onEffect({ type: "unreliable" });
            this.o.onEffect({ type: "stop" });
            this.enterDrain();
          }
        }, NO_REPORT_MS);
      }
      return;
    }
    if (this.state === "armed" && this.count >= MIN_SPACES) {
      const remove = this.inserted;
      this.state = "holding";
      this.inserted = this.swallowed = 0;
      if (remove > 0) this.o.onEffect({ type: "removeSpaces", count: remove });
      this.o.onEffect({ type: "start", via: "repeat" });
      this.armReleaseTimer();
    }
  }

  private armGapTimer(): void {
    if (this.gapTimer !== undefined) this.timers.clearTimer(this.gapTimer);
    // The first repeat may take the whole OS repeat delay; later ones follow quickly.
    const wait = this.count === 1 ? this.holdMs : REPEAT_GAP_MS;
    this.gapTimer = this.timers.setTimer(() => {
      this.gapTimer = undefined;
      if (this.state === "armed") this.abortWithoutStart();
    }, wait);
  }

  private releaseGap(): number {
    const sorted = [...this.gaps].sort((a, b) => a - b);
    const median = sorted.length ? (sorted[Math.floor(sorted.length / 2)] ?? 0) : 0;
    return Math.min(RELEASE_MAX_MS, Math.max(RELEASE_MIN_MS, 2.5 * median));
  }

  private armReleaseTimer(): void {
    if (this.gapTimer !== undefined) this.timers.clearTimer(this.gapTimer);
    this.gapTimer = this.timers.setTimer(() => {
      this.gapTimer = undefined;
      if (this.state === "holding") {
        this.state = "idle";
        this.o.onEffect({ type: "stop" });
      } else if (this.state === "drain") {
        this.state = "idle";
      }
    }, this.releaseGap());
  }

  private noteGap(gap: number): void {
    // A gap above the repeat limit is a stall, not the key's rate.
    if (gap > 0 && gap < REPEAT_GAP_MS * 2) {
      this.gaps.push(gap);
      if (this.gaps.length > 8) this.gaps.shift();
    }
  }

  private enterDrain(): void {
    this.clearTimers();
    this.state = "drain";
    this.lastAt = this.timers.now();
    // Release reports end the drain by themselves; repeat timing waits for the repeats to stop.
    if (this.mode === "repeat") this.armReleaseTimer();
  }

  /** Back to idle from armed: spaces that were held back are typed after all. */
  private abortWithoutStart(): void {
    this.clearTimers();
    const back = this.swallowed;
    if (this.state === "armed" || this.state === "pressed") this.state = "idle";
    this.count = this.inserted = this.swallowed = 0;
    if (back > 0) this.o.onEffect({ type: "insertSpaces", count: back });
  }

  private clearTimers(): void {
    if (this.holdTimer !== undefined) this.timers.clearTimer(this.holdTimer);
    if (this.gapTimer !== undefined) this.timers.clearTimer(this.gapTimer);
    this.holdTimer = this.gapTimer = undefined;
  }
}
