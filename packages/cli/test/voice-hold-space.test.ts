import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HoldEffect, type HoldKey, HoldSpace } from "../src/interactive/voice/hold-space.js";

const space = (kind: HoldKey["kind"] = "press", kitty = false): HoldKey => ({
  kind,
  isSpace: true,
  kitty,
});
const other = (kind: HoldKey["kind"] = "press"): HoldKey => ({
  kind,
  isSpace: false,
  kitty: false,
});

interface Rig {
  m: HoldSpace;
  effects: HoldEffect[];
  /** Spaces that would be in the composer after the key stream (typed minus removed). */
  typed: () => number;
  send: (k: HoldKey) => boolean;
  allow: { value: boolean };
}

function rig(): Rig {
  const effects: HoldEffect[] = [];
  const allow = { value: true };
  const m = new HoldSpace({ onEffect: (e) => effects.push(e), canArm: () => allow.value });
  let typedSpaces = 0;
  const send = (k: HoldKey): boolean => {
    const before = effects.length;
    const { consumed } = m.key(k);
    if (!consumed && k.isSpace && k.kind !== "release") typedSpaces++;
    // Effects emitted synchronously by this key happen after the app typed it.
    void before;
    return consumed;
  };
  const typed = () => {
    let n = typedSpaces;
    for (const e of effects) {
      if (e.type === "removeSpaces") n -= e.count;
      if (e.type === "insertSpaces") n += e.count;
    }
    return n;
  };
  return { m, effects, typed, send, allow };
}

/** Auto-repeat: `n` spaces `gap` ms apart (the first one already sent). */
function repeats(r: Rig, n: number, gap: number, kitty = false) {
  for (let i = 0; i < n; i++) {
    vi.advanceTimersByTime(gap);
    r.send(space(kitty ? "repeat" : "press", kitty));
  }
}

const types = (e: HoldEffect[]) => e.map((x) => x.type);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("hold Space, key-repeat timing (no release reports)", () => {
  it("a single tap types its space and never starts", () => {
    const r = rig();
    expect(r.send(space())).toBe(false);
    vi.advanceTimersByTime(3000);
    expect(r.effects).toEqual([]);
    expect(r.typed()).toBe(1);
  });

  it("normal typing with spaces between words never starts", () => {
    const r = rig();
    for (const word of ["a", "b", "c", "d"]) {
      r.send(other());
      vi.advanceTimersByTime(90);
      expect(r.send(space())).toBe(false);
      vi.advanceTimersByTime(90);
      r.send(other());
      void word;
    }
    vi.advanceTimersByTime(5000);
    expect(r.effects).toEqual([]);
  });

  it("a double space (even fast) never starts and both spaces stay", () => {
    const r = rig();
    r.send(space());
    vi.advanceTimersByTime(80);
    r.send(space());
    vi.advanceTimersByTime(5000);
    expect(r.effects).toEqual([]);
    expect(r.typed()).toBe(2);
  });

  it("holds for one second: removes the typed spaces, starts, then stops after release", () => {
    const r = rig();
    r.send(space());
    // OS delay of 400 ms, then 30 repeats per second.
    vi.advanceTimersByTime(400);
    r.send(space());
    let consumedAfterThree = true;
    for (let i = 0; i < 18; i++) {
      vi.advanceTimersByTime(33);
      consumedAfterThree = r.send(space()) && consumedAfterThree;
    }
    expect(consumedAfterThree).toBe(true);
    expect(types(r.effects)).toEqual([]);
    vi.advanceTimersByTime(10);
    // Key still down at 1 s: the two typed spaces go, listening starts.
    expect(r.effects[0]).toEqual({ type: "removeSpaces", count: 2 });
    expect(r.effects[1]).toEqual({ type: "start", via: "repeat" });
    expect(r.m.holding).toBe(true);
    // More repeats are swallowed and keep it going.
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(33);
      expect(r.send(space())).toBe(true);
    }
    expect(types(r.effects)).toEqual(["removeSpaces", "start"]);
    // Release: no repeat for max(150, 2.5 x 33 = 82) = 150 ms.
    vi.advanceTimersByTime(140);
    expect(types(r.effects)).toEqual(["removeSpaces", "start"]);
    vi.advanceTimersByTime(20);
    expect(types(r.effects)).toEqual(["removeSpaces", "start", "stop"]);
    expect(r.typed()).toBe(0);
  });

  it("releases after 2.5 x the observed interval for a slow repeat rate, capped at 400 ms", () => {
    const r = rig();
    r.send(space());
    vi.advanceTimersByTime(300);
    r.send(space());
    // 100 ms interval: below the 120 ms limit, so still one held key. Release gap 250 ms.
    repeats(r, 8, 100);
    expect(types(r.effects)).toContain("start");
    repeats(r, 4, 100);
    vi.advanceTimersByTime(240);
    expect(types(r.effects)).not.toContain("stop");
    vi.advanceTimersByTime(20);
    expect(types(r.effects)).toContain("stop");
  });

  it("repeat jitter under the limit does not end the hold", () => {
    const r = rig();
    r.send(space());
    vi.advanceTimersByTime(350);
    r.send(space());
    const gaps = [30, 80, 45, 110, 33, 95, 60, 33, 100, 40, 33, 70, 33, 90, 50, 33, 33, 105, 33];
    for (let i = 0; i < 40; i++) {
      vi.advanceTimersByTime(gaps[i % gaps.length] ?? 33);
      r.send(space());
    }
    expect(types(r.effects)).toEqual(["removeSpaces", "start"]);
    expect(r.m.holding).toBe(true);
  });

  it("a hold ended before one second types the held-back spaces back", () => {
    const r = rig();
    r.send(space());
    vi.advanceTimersByTime(300);
    r.send(space());
    repeats(r, 6, 33); // 3rd and later are held back
    vi.advanceTimersByTime(500);
    expect(types(r.effects)).toEqual(["insertSpaces"]);
    expect(r.effects[0]).toEqual({ type: "insertSpaces", count: 6 });
    expect(r.typed()).toBe(8);
  });

  it("another key while arming cancels it and returns the held-back spaces", () => {
    const r = rig();
    r.send(space());
    vi.advanceTimersByTime(300);
    r.send(space());
    repeats(r, 3, 33);
    r.send(other());
    expect(r.effects).toEqual([{ type: "insertSpaces", count: 3 }]);
    vi.advanceTimersByTime(5000);
    expect(types(r.effects)).toEqual(["insertSpaces"]);
  });

  it("never arms when the composer says no (popup, selector, shell, settings)", () => {
    const r = rig();
    r.allow.value = false;
    r.send(space());
    vi.advanceTimersByTime(300);
    expect(r.send(space())).toBe(false);
    repeats(r, 40, 33);
    vi.advanceTimersByTime(5000);
    expect(r.effects).toEqual([]);
  });

  it("does not arm while another listening mode is active", () => {
    const r = rig();
    r.m.setBusy(true);
    r.send(space());
    vi.advanceTimersByTime(300);
    r.send(space());
    repeats(r, 40, 33);
    expect(r.effects).toEqual([]);
    r.m.setBusy(false);
  });

  it("after Esc the key that is still down is swallowed until its repeats stop", () => {
    const r = rig();
    r.send(space());
    vi.advanceTimersByTime(300);
    r.send(space());
    repeats(r, 30, 33);
    expect(r.m.holding).toBe(true);
    r.m.end();
    expect(r.send(space())).toBe(true);
    vi.advanceTimersByTime(33);
    expect(r.send(space())).toBe(true);
    vi.advanceTimersByTime(300);
    // The repeats stopped: the next Space is typing again.
    expect(r.send(space())).toBe(false);
    expect(types(r.effects)).toEqual(["removeSpaces", "start"]);
  });
});

describe("hold Space, kitty release reports", () => {
  it("a tap types one space when the key comes up", () => {
    const r = rig();
    expect(r.send(space("press", true))).toBe(true);
    vi.advanceTimersByTime(60);
    r.send(space("release", true));
    expect(r.effects).toEqual([{ type: "insertSpaces", count: 1 }]);
    vi.advanceTimersByTime(5000);
    expect(r.effects).toHaveLength(1);
  });

  it("starts at one second, stops on release, never types a space", () => {
    const r = rig();
    r.send(space("press", true));
    vi.advanceTimersByTime(500);
    r.send(space("repeat", true));
    vi.advanceTimersByTime(499);
    expect(r.effects).toEqual([]);
    vi.advanceTimersByTime(2);
    expect(r.effects).toEqual([{ type: "start", via: "release" }]);
    r.send(space("repeat", true));
    vi.advanceTimersByTime(2000);
    r.send(space("repeat", true));
    r.send(space("release", true));
    expect(types(r.effects)).toEqual(["start", "stop"]);
    expect(r.typed()).toBe(0);
  });

  it("a rolled-over key flushes the pending space before the next key", () => {
    const r = rig();
    r.send(space("press", true));
    r.send(other());
    expect(r.effects).toEqual([{ type: "insertSpaces", count: 1 }]);
    r.send(space("release", true));
    vi.advanceTimersByTime(3000);
    expect(r.effects).toHaveLength(1);
  });

  it("a terminal that never sends repeats or releases is stopped after a while", () => {
    const r = rig();
    r.send(space("press", true));
    vi.advanceTimersByTime(1001);
    expect(types(r.effects)).toEqual(["start"]);
    vi.advanceTimersByTime(3100);
    expect(types(r.effects)).toEqual(["start", "unreliable", "stop"]);
  });

  it("never arms where the composer says no, and then types normally", () => {
    const r = rig();
    r.allow.value = false;
    expect(r.send(space("press", true))).toBe(false);
    vi.advanceTimersByTime(3000);
    expect(r.effects).toEqual([]);
  });

  it("after Esc the repeats of the held key are swallowed until its release", () => {
    const r = rig();
    r.send(space("press", true));
    vi.advanceTimersByTime(1100);
    r.send(space("repeat", true));
    r.m.end();
    expect(r.send(space("repeat", true))).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(r.send(space("repeat", true))).toBe(true);
    r.send(space("release", true));
    expect(types(r.effects)).toEqual(["start"]);
    // The next press is a new key.
    expect(r.send(space("press", true))).toBe(true);
    r.send(space("release", true));
    expect(types(r.effects)).toEqual(["start", "insertSpaces"]);
  });
});
