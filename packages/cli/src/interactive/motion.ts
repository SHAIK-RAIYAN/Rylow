import type { RylowEvent } from "@rylow/protocol";
import {
  AnimationClock,
  bumpBlock,
  fadeLevel,
  fadeLines,
  type HistoryBlock,
  type Line,
  type MotionProfile,
  type RenderCtx,
  SCANNER_AFTER_MS,
  stallNext,
} from "@rylow/tui";
import { StreamPacer } from "./stream-pacer.js";
import type { InteractiveState } from "./types.js";

/** What the driver needs from the app. */
export interface MotionHost {
  state: InteractiveState;
  renderCtx: RenderCtx;
  /** Coalesced redraw (the clock asks for one per wake-up). */
  requestRender(): void;
  /** stdout is backed up: wait. */
  isBackpressured(): boolean;
  /** Time spent working this turn (waiting for the person excluded), in ms. */
  workingMs(): number;
}

export interface MotionOptions {
  maxFps?: number | undefined;
  /** Only the fullscreen chat can redraw committed history (inline scrollback is permanent). */
  fullscreen: boolean;
  /** Injected for tests; default performance.now / setTimeout. */
  now?: (() => number) | undefined;
  setTimer?: ((fn: () => void, ms: number) => unknown) | undefined;
  clearTimer?: ((h: unknown) => void) | undefined;
}

/** The wordmark is drawn left to right over this long, once. */
export const REVEAL_MS = 300;
const REVEAL_STEP_MS = 40;

/** A new card eases in over this long (3-4 steps), and its glyph flashes for FLASH_MS. */
export const FADE_MS = 120;
export const FLASH_MS = 160;
const FX_STEP_MS = 40;
/** Stall drift step: the EMA is defined per 50 ms. */
const STALL_STEP_MS = 50;

interface Transition {
  block: HistoryBlock;
  original: HistoryBlock["render"];
  startedAt: number;
  fade: boolean;
  flash: boolean;
  lastKey: string;
}

/**
 * Owns the animation clock and everything that moves: the working row (spinner,
 * shimmer, stall drift, elapsed), streamed-text pacing and the short transitions
 * of finished tool cards. It writes only into `renderCtx` (tick, fx, motion) and
 * the history blocks; nothing here touches the terminal.
 */
export class MotionDriver {
  readonly clock: AnimationClock;
  private profile: MotionProfile;
  private readonly host: MotionHost;
  private readonly pacer = new StreamPacer();
  private apply: ((event: RylowEvent) => void) | undefined;
  private lastDelta: RylowEvent | undefined;
  private lastActivityAt = 0;
  private working = false;
  private waiting = false;
  private fullscreen: boolean;
  private transitions: Transition[] = [];
  private lastElapsedSec = -1;
  /** Frames drawn by the clock since start (tests and budgets). */
  frames = 0;

  constructor(profile: MotionProfile, host: MotionHost, opts: MotionOptions) {
    this.profile = profile;
    this.host = host;
    this.fullscreen = opts.fullscreen;
    this.clock = new AnimationClock({
      render: () => {
        this.frames += 1;
        host.requestRender();
      },
      now: opts.now,
      setTimer: opts.setTimer,
      clearTimer: opts.clearTimer,
      maxFps: opts.maxFps,
      canWrite: () => !host.isBackpressured(),
    });
    this.applyProfile();
  }

  getProfile(): MotionProfile {
    return this.profile;
  }

  /** Live change of the motion mode: animations restart under the new profile. */
  setProfile(profile: MotionProfile): void {
    this.profile = profile;
    this.applyProfile();
    if (this.working) {
      this.stopWorking();
      this.startWorking();
    }
  }

  private applyProfile(): void {
    const ctx = this.host.renderCtx;
    ctx.motion = this.profile;
    ctx.reducedMotion = this.profile.mode !== "full";
    ctx.fx = {};
    this.pacer.setMode(this.profile.pacing === "coalesce" ? "coalesce" : "adaptive");
  }

  // ---- working row ----

  /** A turn begins: spinner and shimmer (full), or only the 1 Hz timer (reduced, off). */
  startWorking(): void {
    if (this.working) return;
    this.working = true;
    const now = this.clock.now();
    this.lastActivityAt = now;
    this.lastElapsedSec = -1;
    const fx = this.host.renderCtx.fx ?? {};
    this.host.renderCtx.fx = fx;
    fx.shimmerStep = this.profile.shimmer !== "none" ? 0 : undefined;
    fx.stall = 0;
    fx.scanStep = 0;
    if (this.profile.spinner === "dots" || this.profile.spinner === "line") {
      const ms = this.profile.spinnerMs;
      this.clock.start({
        id: "working",
        intervalMs: ms,
        tick: (t) => this.tickWorking(t, ms),
      });
    } else if (this.profile.liveTimer) {
      this.clock.start({
        id: "elapsed",
        intervalMs: 1000,
        nextDelay: () => {
          const into = this.host.workingMs() % 1000;
          return 1000 - into + 4;
        },
        tick: (t) => this.tickElapsed(t),
      });
    }
  }

  stopWorking(): void {
    this.working = false;
    this.clock.stop("working");
    this.clock.stop("elapsed");
    const fx = this.host.renderCtx.fx;
    if (fx) {
      fx.shimmerStep = undefined;
      fx.stall = 0;
    }
  }

  private runningTools(): boolean {
    for (const c of this.host.state.activeToolCards.values()) {
      if (c.status === "running") return true;
    }
    return false;
  }

  /** Stall drift: nothing from the model for stallMs and no tool running. */
  private updateStall(now: number, stepsOf50ms: number): void {
    const fx = this.host.renderCtx.fx;
    if (!fx) return;
    const stalled =
      now - this.lastActivityAt >= this.profile.stallMs &&
      !this.runningTools() &&
      !this.host.state.approvalPrompt;
    if (!stalled) {
      fx.stall = 0;
      return;
    }
    if (this.profile.mode === "full") {
      let k = fx.stall ?? 0;
      for (let i = 0; i < stepsOf50ms; i++) k = stallNext(k);
      fx.stall = k;
    } else {
      fx.stall = 1;
    }
  }

  private tickWorking(now: number, ms: number): boolean {
    const st = this.host.state;
    st.tick = (st.tick ?? 0) + 1;
    const ctx = this.host.renderCtx;
    ctx.tick = st.tick;
    const fx = ctx.fx ?? {};
    ctx.fx = fx;
    fx.scanStep = st.tick;
    this.updateStall(now, Math.max(1, Math.round(ms / STALL_STEP_MS)));
    const stalled = (fx.stall ?? 0) > 0;
    // One moving thing at a time on the row: no shimmer while stalled or while a scanner runs.
    const scanning = this.profile.scanner === "bar" && this.longRunningTool();
    if (this.profile.shimmer === "none" || stalled || scanning) fx.shimmerStep = undefined;
    else fx.shimmerStep = (fx.shimmerStep ?? 0) + 1;
    return true;
  }

  /** A tool has run long enough (SCANNER_AFTER_MS) to show its own scanner. */
  private longRunningTool(): boolean {
    const st = this.host.state;
    const now = st.now ? st.now() : Date.now();
    for (const c of st.activeToolCards.values()) {
      if (
        c.status === "running" &&
        c.startTime !== undefined &&
        now - c.startTime >= SCANNER_AFTER_MS
      ) {
        return true;
      }
    }
    return false;
  }

  get isWorking(): boolean {
    return this.working;
  }

  private tickElapsed(now: number): boolean {
    this.updateStall(now, 1);
    const sec = Math.floor(this.host.workingMs() / 1000);
    if (sec === this.lastElapsedSec && (this.host.renderCtx.fx?.stall ?? 0) === 0) return false;
    this.lastElapsedSec = sec;
    return true;
  }

  /** Any sign of life from the model or a tool: the stall clock restarts. */
  noteActivity(): void {
    this.lastActivityAt = this.clock.now();
    const fx = this.host.renderCtx.fx;
    if (fx && (fx.stall ?? 0) > 0) fx.stall = 0;
  }

  // ---- pause conditions ----

  private focused = true;

  /** Whether the terminal window has focus (the voice wave reads it). */
  get isFocused(): boolean {
    return this.focused;
  }

  setFocused(focused: boolean): void {
    this.focused = focused;
    if (focused) this.clock.resume("blur");
    else this.clock.pause("blur");
  }

  /** The agent waits for the person (approval, question, selector): nothing decorative moves. */
  sync(): void {
    const s = this.host.state;
    const waiting = Boolean(s.approvalPrompt || s.questionPrompt || s.inputModal || s.selector);
    if (waiting === this.waiting) return;
    this.waiting = waiting;
    if (waiting) this.clock.pause("waiting");
    else {
      // The stall clock does not count the wait.
      this.lastActivityAt = this.clock.now();
      this.clock.resume("waiting");
    }
  }

  // ---- streamed text ----

  /**
   * Entry point for events from the agent. Text deltas are paced (or coalesced);
   * every other event first flushes what is waiting, so order is kept.
   */
  route(event: RylowEvent, apply: (event: RylowEvent) => void): void {
    this.apply = apply;
    this.noteActivity();
    if (event.type === "assistant.delta" && this.profile.pacing !== "none") {
      this.lastDelta = event;
      this.pacer.push(event.data.textDelta, this.clock.now());
      this.ensurePacing();
      return;
    }
    this.flushStream();
    apply(event);
  }

  private ensurePacing(): void {
    if (this.clock.has("stream")) return;
    // The first text after a pause shows at once; the clock paces what follows (and stops
    // itself on a tick with nothing left).
    const now = this.pacer.release(this.clock.now());
    if (now) this.emitDelta(now);
    const ms = this.profile.pacing === "coalesce" ? this.profile.coalesceMs : 33;
    this.clock.start({
      id: "stream",
      intervalMs: ms,
      essential: true,
      tick: (t) => {
        const text = this.pacer.release(t);
        if (!this.pacer.pending) this.clock.stop("stream");
        if (!text) return false;
        this.emitDelta(text);
        // The app's apply() already asked for a render.
        return false;
      },
    });
  }

  private emitDelta(text: string): void {
    const tpl = this.lastDelta;
    if (tpl?.type !== "assistant.delta" || !this.apply) return;
    this.apply({ ...tpl, data: { ...tpl.data, textDelta: text } } as RylowEvent);
  }

  /** Shows everything still queued (end of stream, interrupt, any other event). */
  flushStream(): void {
    this.clock.stop("stream");
    if (!this.pacer.pending) return;
    this.emitDelta(this.pacer.flush());
  }

  get streamPending(): boolean {
    return this.pacer.pending;
  }

  // ---- transitions of committed blocks ----

  /**
   * A card was just committed to the history: it eases in (fade) and its glyph
   * flashes. Needs the fullscreen chat (inline scrollback never redraws) and a
   * view at the bottom (what is scrolled out of sight is not animated).
   */
  transitionIn(block: HistoryBlock, opts: { fade?: boolean; flash?: boolean }): void {
    const fade = Boolean(opts.fade) && this.profile.fade;
    const flash = Boolean(opts.flash) && this.profile.flash !== "none";
    if ((!fade && !flash) || !this.fullscreen) return;
    if ((this.host.state.chatScrollOffset ?? 0) > 0) return;
    const t: Transition = {
      block,
      original: block.render,
      startedAt: this.clock.now(),
      fade,
      flash,
      lastKey: "",
    };
    this.transitions.push(t);
    this.paint(t, 0);
    if (!this.clock.has("fx")) {
      this.clock.start({
        id: "fx",
        intervalMs: FX_STEP_MS,
        tick: (now) => this.tickTransitions(now),
      });
    }
  }

  private paint(t: Transition, elapsed: number): boolean {
    const done = elapsed >= Math.max(t.fade ? FADE_MS : 0, t.flash ? FLASH_MS : 0);
    const level = t.fade ? fadeLevel(elapsed, FADE_MS) : 8;
    const flash = t.flash ? Math.min(1, elapsed / FLASH_MS) : undefined;
    const key = done ? "done" : `${level}:${flash === undefined ? "-" : Math.round(flash * 8)}`;
    if (key === t.lastKey) return done;
    t.lastKey = key;
    if (done) {
      t.block.render = t.original;
    } else {
      const original = t.original;
      t.block.render = (at: RenderCtx): Line[] => {
        const lines = original({
          ...at,
          fx: flash === undefined ? at.fx : { ...at.fx, flash },
        });
        return level >= 8 ? lines : fadeLines(lines, level);
      };
    }
    bumpBlock(t.block);
    return done;
  }

  private tickTransitions(now: number): boolean {
    const scrolledAway = (this.host.state.chatScrollOffset ?? 0) > 0;
    let changed = false;
    for (const t of [...this.transitions]) {
      // Scrolled out of sight: jump to the end state.
      const done = this.paint(t, scrolledAway ? Number.POSITIVE_INFINITY : now - t.startedAt);
      changed = true;
      if (done) this.transitions.splice(this.transitions.indexOf(t), 1);
    }
    if (this.transitions.length === 0) this.clock.stop("fx");
    return changed;
  }

  /**
   * Draws a block left to right over REVEAL_MS: `set` gets 0..1 (then the block is laid out
   * again). Only in full motion on the fullscreen chat; returns false (and does nothing)
   * otherwise, so the caller shows the finished block at once.
   */
  startReveal(block: HistoryBlock, set: (fraction: number) => void, ms = REVEAL_MS): boolean {
    if (!this.profile.fade || !this.fullscreen) return false;
    const startedAt = this.clock.now();
    let last = -1;
    set(0);
    bumpBlock(block);
    this.clock.start({
      id: "reveal",
      intervalMs: REVEAL_STEP_MS,
      tick: (now) => {
        const f = Math.min(1, (now - startedAt) / ms);
        const step = f >= 1 ? 1 : Math.floor(f * 12) / 12;
        const done = f >= 1;
        const changed = step !== last;
        if (changed) {
          last = step;
          set(step);
          bumpBlock(block);
        }
        if (done) this.clock.stop("reveal");
        return changed;
      },
    });
    return true;
  }

  get activeTransitions(): number {
    return this.transitions.length;
  }

  dispose(): void {
    for (const t of this.transitions) t.block.render = t.original;
    this.transitions = [];
    this.clock.dispose();
  }
}
