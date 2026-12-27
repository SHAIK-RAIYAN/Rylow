import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnimationClock } from "../src/motion/clock.js";
import { resolveMotionProfile } from "../src/motion/profile.js";

const full = { colorDepth: 24, unicode: "full" } as const;

describe("AnimationClock (UX2-M01)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function make(opts: { maxFps?: number; canWrite?: () => boolean } = {}) {
    const render = vi.fn();
    const clock = new AnimationClock({
      render,
      now: () => performance.now(),
      ...opts,
    });
    return { clock, render };
  }

  it("re-arms after a throwing render or tick (UX4-TUI-01)", () => {
    const { clock, render } = make();
    render.mockImplementationOnce(() => {
      throw new Error("render boom");
    });
    clock.start({ id: "a", intervalMs: 80, tick: () => true });
    expect(() => vi.advanceTimersByTime(80)).toThrow("render boom");
    expect(clock.armed).toBe(true);
    vi.advanceTimersByTime(80);
    expect(render).toHaveBeenCalledTimes(2);
    clock.dispose();
  });

  it("owns zero timers while idle and again after the last animation stops", () => {
    const { clock } = make();
    expect(vi.getTimerCount()).toBe(0);
    clock.start({ id: "a", intervalMs: 80, tick: () => true });
    expect(vi.getTimerCount()).toBe(1);
    expect(clock.armed).toBe(true);
    clock.stop("a");
    expect(vi.getTimerCount()).toBe(0);
    expect(clock.armed).toBe(false);
  });

  it("renders once per wake-up even with several animations due", () => {
    const { clock, render } = make();
    clock.start({ id: "a", intervalMs: 80, tick: () => true });
    clock.start({ id: "b", intervalMs: 80, tick: () => true });
    vi.advanceTimersByTime(80);
    expect(render).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(80);
    expect(render).toHaveBeenCalledTimes(2);
  });

  it("skips the render when no animation changed anything", () => {
    const { clock, render } = make();
    clock.start({ id: "a", intervalMs: 50, tick: () => false });
    vi.advanceTimersByTime(500);
    expect(render).not.toHaveBeenCalled();
  });

  it("never goes below 16 ms or the maxFps period", () => {
    const fast = make();
    fast.clock.start({ id: "a", intervalMs: 1, tick: () => true });
    vi.advanceTimersByTime(160);
    expect(fast.render.mock.calls.length).toBeLessThanOrEqual(10);

    const capped = make({ maxFps: 10 });
    capped.clock.start({ id: "a", intervalMs: 20, tick: () => true });
    vi.advanceTimersByTime(1000);
    expect(capped.render.mock.calls.length).toBeLessThanOrEqual(10);
  });

  it("pauses decorative animations and arms no timer; essential ones keep going", () => {
    const { clock, render } = make();
    clock.start({ id: "deco", intervalMs: 80, tick: () => true });
    clock.pause("blur");
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(render).not.toHaveBeenCalled();

    clock.start({ id: "pace", intervalMs: 33, essential: true, tick: () => true });
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(100);
    expect(render).toHaveBeenCalled();
    clock.stop("pace");
    expect(vi.getTimerCount()).toBe(0);

    clock.resume("blur");
    expect(vi.getTimerCount()).toBe(1);
    render.mockClear();
    vi.advanceTimersByTime(160);
    expect(render.mock.calls.length).toBeGreaterThan(0);
    // No burst of the frames missed while paused.
    expect(render.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it("polls slowly while the element is scrolled out of view, and does not tick it", () => {
    const { clock, render } = make();
    let visible = false;
    const tick = vi.fn(() => true);
    clock.start({ id: "a", intervalMs: 80, tick, visible: () => visible });
    vi.advanceTimersByTime(1000);
    expect(tick).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
    visible = true;
    vi.advanceTimersByTime(400);
    expect(tick).toHaveBeenCalled();
  });

  it("waits while stdout is backed up and carries on after", () => {
    let ok = false;
    const { clock, render } = make({ canWrite: () => ok });
    clock.start({ id: "a", intervalMs: 80, tick: () => true });
    vi.advanceTimersByTime(1000);
    expect(render).not.toHaveBeenCalled();
    ok = true;
    vi.advanceTimersByTime(150);
    expect(render).toHaveBeenCalled();
  });

  it("an animation can stop itself from its own tick", () => {
    const { clock } = make();
    clock.start({
      id: "once",
      intervalMs: 40,
      tick: () => {
        clock.stop("once");
        return true;
      },
    });
    vi.advanceTimersByTime(40);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aligns a timer to whole seconds with nextDelay", () => {
    const { clock, render } = make();
    clock.start({ id: "sec", intervalMs: 1000, nextDelay: () => 1000, tick: () => true });
    vi.advanceTimersByTime(3000);
    expect(render).toHaveBeenCalledTimes(3);
  });

  it("dispose leaves nothing behind", () => {
    const { clock } = make();
    clock.start({ id: "a", intervalMs: 80, tick: () => true });
    clock.dispose();
    expect(vi.getTimerCount()).toBe(0);
    clock.start({ id: "b", intervalMs: 80, tick: () => true });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("resolveMotionProfile (UX2-M01)", () => {
  it("is full by default in a modern terminal", () => {
    const p = resolveMotionProfile({ caps: full, env: {} });
    expect(p).toMatchObject({
      mode: "full",
      spinner: "dots",
      spinnerMs: 80,
      shimmer: "truecolor",
      pacing: "adaptive",
      fade: true,
      flash: "color",
      scanner: "bar",
    });
  });

  it("lowers to the ASCII line spinner at 130 ms on basic unicode, ascii and conhost", () => {
    for (const caps of [
      { colorDepth: 24, unicode: "basic" },
      { colorDepth: 8, unicode: "ascii" },
    ] as const) {
      const p = resolveMotionProfile({ caps, env: {} });
      expect(p.spinner).toBe("line");
      expect(p.spinnerMs).toBe(130);
    }
    expect(resolveMotionProfile({ caps: full, env: {}, conhost: true }).spinner).toBe("line");
  });

  it("scales effects with color depth", () => {
    const c256 = resolveMotionProfile({ caps: { colorDepth: 8, unicode: "full" }, env: {} });
    expect(c256).toMatchObject({ shimmer: "256", fade: false, flash: "color", scanner: "bar" });
    const c16 = resolveMotionProfile({ caps: { colorDepth: 4, unicode: "full" }, env: {} });
    expect(c16).toMatchObject({ shimmer: "none", fade: false, flash: "bold", scanner: "spinner" });
    const none = resolveMotionProfile({ caps: { colorDepth: 0, unicode: "full" }, env: {} });
    expect(none).toMatchObject({ shimmer: "none", fade: false, flash: "none", spinner: "dots" });
  });

  it("reduced: still glyph, coalesced streaming, no effects", () => {
    const p = resolveMotionProfile({ caps: full, env: {}, setting: "reduced" });
    expect(p).toMatchObject({
      mode: "reduced",
      spinner: "static",
      shimmer: "none",
      pacing: "coalesce",
      coalesceMs: 30,
      fade: false,
      flash: "none",
      scanner: "none",
      liveTimer: true,
    });
  });

  it("env and settings only lower the mode", () => {
    const r = (env: NodeJS.ProcessEnv, extra: object = {}) =>
      resolveMotionProfile({ caps: full, env, ...extra }).mode;
    expect(r({ RYLOW_MOTION: "off" })).toBe("off");
    expect(r({ RYLOW_MOTION: "reduced" })).toBe("reduced");
    expect(r({ NO_MOTION: "1" })).toBe("off");
    expect(r({ NO_MOTION: "" })).toBe("full");
    expect(r({}, { legacyReduced: true })).toBe("reduced");
    expect(r({ RYLOW_MOTION: "reduced" }, { setting: "off" })).toBe("off");
    expect(r({ RYLOW_MOTION: "full" }, { setting: "off" })).toBe("off");
  });

  it("screen readers and plain output get off, with no live timer", () => {
    const p = resolveMotionProfile({ caps: full, env: {}, linear: true });
    expect(p).toMatchObject({ mode: "off", spinner: "none", pacing: "none", liveTimer: false });
  });

  it("off on a terminal keeps the elapsed counter but nothing else moves", () => {
    const p = resolveMotionProfile({ caps: full, env: {}, setting: "off" });
    expect(p).toMatchObject({
      mode: "off",
      spinner: "none",
      shimmer: "none",
      fade: false,
      flash: "none",
      scanner: "none",
      pacing: "none",
      liveTimer: true,
    });
  });

  it("SSH is reduced by default with a 60 ms coalesce; RYLOW_MOTION=full opts back in, slower", () => {
    const ssh = resolveMotionProfile({ caps: full, env: { SSH_CONNECTION: "1 2 3 4" } });
    expect(ssh).toMatchObject({ mode: "reduced", reason: "ssh", coalesceMs: 60, slow: true });
    const back = resolveMotionProfile({
      caps: full,
      env: { SSH_CONNECTION: "1 2 3 4", RYLOW_MOTION: "full" },
    });
    expect(back).toMatchObject({ mode: "full", slow: true, spinnerMs: 120 });
  });
});
