import { createWave, type RenderCtx, renderVoiceWave, rylowDarkTheme, waveLine } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildFrame } from "../src/interactive/reducer.js";
import { voiceRows } from "../src/interactive/voice/rows.js";
import { makeState } from "./helpers/state.js";
import { type FakeSession, makeRig, type Rig } from "./helpers/voice-fakes.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

const ctx = (width = 80, rows = 30, depth: 0 | 4 | 8 | 24 = 24): RenderCtx => ({
  width,
  rows,
  theme: rylowDarkTheme,
  caps: {
    synchronizedOutput: false,
    kittyKeyboard: false,
    bracketedPaste: false,
    hyperlinks: false,
    colorDepth: depth,
    unicode: "full",
  },
});

const text = (lines: Array<Array<{ text: string }>>) =>
  lines.map((l) => l.map((s) => s.text).join(""));

function rig(over: Partial<Parameters<typeof makeRig>[2]> = {}): Rig {
  return makeRig({ holdToTalk: false }, undefined, { wave: "full", ...over });
}

/** Advances the fake clock by `ms`, ticking the wave ticker every 33 ms like the clock does. */
function run(r: Rig, ms: number, each?: () => void): void {
  for (let t = 0; t < ms; t += 33) {
    r.clock.t += 33;
    r.tickers.get("voice")?.(r.clock.t);
    each?.();
  }
}

const session = (r: Rig): FakeSession => {
  const s = r.fv.sessions.at(-1);
  if (!s) throw new Error("no session");
  return s;
};

async function listen(r: Rig): Promise<void> {
  void r.controller.start("toggle");
  await settle(10);
  expect(r.controller.ui.phase).toBe("listening");
}

describe("wave lifecycle through the controller (fake clock)", () => {
  it("full flow: appear, listen, release, transcribing (at least 250 ms), exit, gone", async () => {
    const r = rig();
    await listen(r);
    const wave = r.controller.ui.wave;
    expect(wave?.stage).toBe("live");
    expect(r.tickers.has("voice")).toBe(true);
    run(r, 600, () => session(r).emit("level", 0.5));
    expect(waveLine(wave as never)).toBe(1);
    session(r).finalText = "list the failing tests";
    await r.controller.stop(); // the final text lands at once
    expect(r.controller.ui.phase).toBe("idle");
    expect(r.controller.ui.wave?.stage).toBe("finalizing"); // held for the minimum time
    expect(r.controller.ui.wave?.closeAt).toBeDefined();
    run(r, 200);
    expect(r.controller.ui.wave?.stage).toBe("finalizing");
    run(r, 100);
    expect(r.controller.ui.wave?.stage).toBe("closing");
    expect(r.controller.ui.wave?.cancelled).toBe(false);
    run(r, 300);
    expect(r.controller.ui.wave).toBeUndefined();
    expect(r.tickers.has("voice")).toBe(false); // no timer after the exit
    expect(r.composer.buffer).toContain("list the failing tests");
  });

  it("the layout changes once at the end: the row count is constant until the exit is over", async () => {
    const r = rig();
    await listen(r);
    const counts: number[] = [];
    const sample = () => {
      const ui = r.controller.ui;
      counts.push(voiceRows(ui, ctx(), false).length);
    };
    run(r, 500, sample);
    session(r).finalText = "ok";
    await r.controller.stop();
    run(r, 800, sample);
    // 2 wave rows + the hint row all along, then nothing: exactly one change after the start.
    const changes = counts.filter((c, i) => i > 0 && c !== counts[i - 1]).length;
    const firstZero = counts.indexOf(0);
    expect(firstZero).toBeGreaterThan(20);
    expect(counts.slice(0, firstZero).every((c) => c === 3)).toBe(true);
    expect(counts.slice(firstZero).every((c) => c === 0)).toBe(true);
    expect(changes).toBe(1);
  });

  it("cancel (Esc): the faster exit, hint says Cancelled, then gone", async () => {
    const r = rig();
    await listen(r);
    run(r, 500);
    r.controller.cancel();
    const wave = r.controller.ui.wave;
    expect(wave?.stage).toBe("closing");
    expect(wave?.cancelled).toBe(true);
    const rows = text(voiceRows(r.controller.ui, ctx(), false));
    expect(rows.at(-1)).toContain("Cancelled");
    run(r, 120);
    expect(r.controller.ui.wave).toBeDefined();
    run(r, 100);
    expect(r.controller.ui.wave).toBeUndefined();
    expect(r.tickers.has("voice")).toBe(false);
  });

  it("a very short hold: release before the appear ends never breaks a frame", async () => {
    const r = rig();
    await listen(r);
    run(r, 100);
    session(r).finalText = "";
    await r.controller.stop();
    const widths: number[] = [];
    run(r, 900, () => {
      const rows = voiceRows(r.controller.ui, ctx(), false);
      if (r.controller.ui.wave) expect(rows).toHaveLength(3);
      widths.push(rows.length);
    });
    expect(r.controller.ui.wave).toBeUndefined();
    expect(widths[widths.length - 1]).toBe(0);
  });

  it("pressing again during the exit reverses into the appear from the current state", async () => {
    const r = rig();
    await listen(r);
    run(r, 500);
    session(r).finalText = "one";
    await r.controller.stop();
    run(r, 330); // into the exit
    const wave = r.controller.ui.wave;
    expect(wave?.stage).toBe("closing");
    run(r, 66);
    const before = waveLine(wave as never);
    expect(before).toBeLessThan(1);
    expect(before).toBeGreaterThan(0);
    await r.controller.start("toggle");
    await settle(10);
    expect(r.controller.ui.phase).toBe("listening");
    expect(r.controller.ui.wave).toBe(wave); // the same wave, reversed
    expect(wave?.stage).toBe("live");
    expect(waveLine(wave as never)).toBeCloseTo(before, 6); // no flash
    run(r, 400);
    expect(waveLine(wave as never)).toBe(1);
    expect(r.tickers.has("voice")).toBe(true);
  });

  it("an error mid-listen plays the cancel-style exit, then leaves the one-line error", async () => {
    const r = rig();
    await listen(r);
    run(r, 300);
    session(r).emit("error", {
      code: "DEVICE_CHANGED",
      message: "The microphone changed",
      hint: "",
      fatal: true,
    });
    const ui = r.controller.ui;
    expect(ui.error).toBeDefined();
    expect(ui.wave?.cancelled).toBe(true);
    const during = text(voiceRows(ui, ctx(), false));
    expect(during).toHaveLength(3); // the wave rows stay reserved, with the error as the hint
    expect(during.at(-1)).toContain("✗");
    run(r, 300);
    expect(ui.wave).toBeUndefined();
    const after = text(voiceRows(ui, ctx(), false));
    expect(after).toHaveLength(1);
    expect(after[0]).toContain("✗");
    expect(r.tickers.has("voice")).toBe(false);
  });

  it("a modal view opening while listening: the wave goes at once and voice stops", async () => {
    const r = rig();
    await listen(r);
    run(r, 300);
    session(r).finalText = "so far";
    r.controller.dropForModal();
    expect(r.controller.ui.wave).toBeUndefined();
    expect(r.tickers.has("voice")).toBe(false);
    expect(session(r).stopped).toBe(true);
    await settle(10);
    expect(voiceRows(r.controller.ui, ctx(), false).length).toBeLessThanOrEqual(1);
    // While already exiting, a modal removes the rows immediately as well.
    const r2 = rig();
    await listen(r2);
    run(r2, 300);
    r2.controller.cancel();
    expect(r2.controller.ui.wave?.stage).toBe("closing");
    r2.controller.dropForModal();
    expect(r2.controller.ui.wave).toBeUndefined();
    expect(voiceRows(r2.controller.ui, ctx(), false)).toEqual([]);
  });

  it("focus lost: the frames stop with the clock; ending while blurred drops the rows at once", async () => {
    const r = rig();
    await listen(r);
    run(r, 300);
    r.focus.value = false; // the app also pauses the clock, so no ticks arrive
    session(r).finalText = "x";
    await r.controller.stop();
    expect(r.controller.ui.wave).toBeUndefined();
    expect(r.tickers.has("voice")).toBe(false);
    expect(voiceRows(r.controller.ui, ctx(), false)).toEqual([]);
  });

  it("exit while listening (dispose): session cancelled, ticker gone, nothing animated", async () => {
    const r = rig();
    await listen(r);
    run(r, 300);
    r.controller.dispose();
    expect(session(r).cancelled).toBe(true);
    expect(r.controller.ui.wave).toBeUndefined();
    expect(r.tickers.has("voice")).toBe(false);
  });

  it("plain, screen-reader and motion-off hosts get no wave at all", async () => {
    for (const extra of [{ plain: true }, { wave: "off" as const }]) {
      const r = rig(extra);
      await listen(r);
      expect(r.controller.ui.wave).toBeUndefined();
      expect(r.tickers.has("voice")).toBe(false);
      expect(voiceRows(r.controller.ui, ctx(), extra.plain === true)).toSatisfy(
        (rows: unknown[]) => extra.plain === true || rows.length === 1,
      );
    }
  });

  it("reduced motion: instant rows, a still bump, instant exit", async () => {
    const r = rig({ wave: "reduced" });
    await listen(r);
    expect(r.controller.ui.wave?.mode).toBe("reduced");
    expect(waveLine(r.controller.ui.wave as never)).toBe(1); // no appear animation
    session(r).finalText = "x";
    await r.controller.stop();
    expect(r.controller.ui.wave).toBeUndefined(); // no exit animation
    expect(r.tickers.has("voice")).toBe(false);
  });
});

describe("wave position and layout (frame)", () => {
  const frameWith = (over: (s: ReturnType<typeof makeState>) => void, c = ctx(80, 30)) => {
    const s = makeState();
    s.isRunning = false;
    const wave = createWave(0);
    wave.t = 600;
    wave.stageAt = 0;
    s.voice = { phase: "listening", mode: "hold", levels: [], partial: "", wave };
    s.composer.buffer = "fix the bug";
    s.composer.cursor = 11;
    over(s);
    return text(buildFrame(s, c).live);
  };
  const idx = (rows: string[], needle: string | RegExp) =>
    rows.findIndex((l) => (typeof needle === "string" ? l.includes(needle) : needle.test(l)));

  it("order: composer box, wave rows, hint row, status line", () => {
    const rows = frameWith(() => undefined);
    const box = idx(rows, "fix the bug");
    const braille = rows.map((l, i) => (/[⠀-⣿]/.test(l) ? i : -1)).filter((i) => i >= 0);
    const hint = idx(rows, "Listening");
    const status = idx(rows, "mic");
    expect(box).toBeGreaterThanOrEqual(0);
    expect(braille.length).toBeGreaterThan(0);
    expect(Math.min(...braille)).toBeGreaterThan(box);
    expect(hint).toBe(Math.max(...braille) + 1);
    expect(status).toBeGreaterThan(hint);
    // The composer box closes before the wave starts.
    expect(rows[hint - 3]).toMatch(/╰─+╯/);
    expect(rows[hint - 2]?.trim() === "" || /[⠀-⣿]/.test(rows[hint - 2] ?? "")).toBe(true);
  });

  it("aligned with the composer's inner width", () => {
    const rows = frameWith(() => undefined);
    const bottom = rows.find((l) => /^ {2}[⠀-⣿]{60}/.test(l)) as string;
    expect(bottom).toBeDefined();
    const wave = bottom.trimEnd();
    expect(wave.length).toBe(2 + 76); // inside "│ " ... " │" of an 80-column box
  });

  it("a turn running while listening: the wave stays under the composer", () => {
    const rows = frameWith((s) => {
      s.isRunning = true;
      s.currentAssistantStreaming = "Reading the files now";
    });
    const box = idx(rows, "fix the bug");
    const hint = idx(rows, "Listening");
    expect(hint).toBeGreaterThan(box);
    expect(rows.some((l) => /[⠀-⣿]/.test(l))).toBe(true);
  });

  it("a modal view draws no wave over it", () => {
    const rows = frameWith((s) => {
      s.selector = {
        title: "Pick a model",
        items: [{ id: "a", label: "alpha" }],
        selected: 0,
      } as never;
    });
    expect(rows.some((l) => /[⠀-⣿]/.test(l))).toBe(false);
    expect(idx(rows, "Pick a model")).toBeGreaterThanOrEqual(0);
  });

  it("small windows: 1 row under 51 columns, hint only under 12 rows, back at full size", () => {
    const count = (c: RenderCtx) =>
      voiceRows(
        (() => {
          const w = createWave(0);
          w.t = 600;
          return { phase: "listening", mode: "hold", levels: [], partial: "", wave: w } as never;
        })(),
        c,
        false,
      ).length;
    expect(count(ctx(80, 30))).toBe(3);
    expect(count(ctx(45, 30))).toBe(2);
    expect(count(ctx(120, 10))).toBe(1);
    expect(count(ctx(120, 30))).toBe(3);
    for (const width of [1, 3, 8, 20]) expect(() => count(ctx(width, 30))).not.toThrow();
  });

  it("theme and colour depth: styles are theme tokens, so a theme change shows on the next frame", () => {
    const w = createWave(0);
    w.t = 800;
    const dark = renderVoiceWave(w, ctx(80, 30, 24));
    const mono = renderVoiceWave(w, ctx(80, 30, 0));
    expect(JSON.stringify(dark)).toContain("text.muted");
    expect(JSON.stringify(mono)).not.toContain("style");
  });
});
