import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import type { RenderCtx } from "../src/components/types.js";
import {
  createWave,
  easeOutBack,
  followLevel,
  isLightTheme,
  renderVoiceWave,
  WAVE_ATTACK_MS,
  WAVE_CANCEL_MS,
  WAVE_EXIT_MS,
  WAVE_FLATTEN_MS,
  WAVE_LINE_MS,
  WAVE_MIN_TRANSCRIBE_MS,
  WAVE_RELEASE_MS,
  WAVE_RISE_MS,
  WAVE_SWEEP_MS,
  type WaveState,
  waveAdvance,
  waveCells,
  waveClose,
  waveDone,
  waveFeed,
  waveFinalize,
  waveHeights,
  waveLabel,
  waveLine,
  waveRestart,
  waveRows,
  waveStepStyle,
} from "../src/components/voice-wave.js";
import { contrastRatio } from "../src/theme/color-math.js";
import { parseHex, resolveColorRgb } from "../src/theme/palette.js";
import { ThemeResolver } from "../src/theme/resolver.js";
import { getTheme } from "../src/theme/themes/index.js";

type Depth = 0 | 4 | 8 | 24;

function ctx(
  width: number,
  rows: number | undefined,
  o: { unicode?: "full" | "basic" | "ascii"; depth?: Depth } = {},
): RenderCtx {
  return {
    width,
    rows,
    theme: getTheme("rylow-dark"),
    caps: {
      colorDepth: o.depth ?? 24,
      unicode: o.unicode ?? "full",
      kittyKeyboard: false,
      synchronizedOutput: false,
      bracketedPaste: false,
      hyperlinks: false,
    },
  };
}

/** Listening with a steady loudness: a 33 ms tick stream from t=0 to `ms`. */
function steady(level: number, ms: number, mode: "full" | "reduced" = "full"): WaveState {
  const s = createWave(0, mode);
  for (let t = 33; t <= ms; t += 33) waveFeed(s, level, t);
  waveFeed(s, level, ms);
  return s;
}

const text = (lines: ReturnType<typeof renderVoiceWave>) =>
  lines.map((l) => l.map((x) => x.text).join(""));

function unimodal(h: number[]): boolean {
  let i = 0;
  while (i + 1 < h.length && (h[i + 1] as number) >= (h[i] as number)) i++;
  while (i + 1 < h.length && (h[i + 1] as number) <= (h[i] as number)) i++;
  return i >= h.length - 1;
}

describe("voice wave geometry", () => {
  it("row count: 2 rows, 1 at 50 columns or fewer", () => {
    for (const rows of [undefined, 20, 24, 30, 50]) {
      expect(waveRows({ width: 100, rows }, "full")).toBe(2);
      expect(waveRows({ width: 100, rows }, "reduced")).toBe(2);
      expect(waveRows({ width: 50, rows }, "full")).toBe(1);
    }
    expect(waveRows({ width: 51, rows: 40 }, "full")).toBe(2);
  });

  /** Dot range [lo, hi] (heights) lit in each dot column of the rendered rows. */
  function rangesOf(rows: string[], cells: number): Array<[number, number]> {
    const total = rows.length * 4;
    const bits = [
      [0x01, 0x02, 0x04, 0x40],
      [0x08, 0x10, 0x20, 0x80],
    ];
    const out: Array<[number, number]> = [];
    for (let c = 0; c < cells * 2; c++) {
      let lo = 99;
      let hi = -1;
      for (let r = 0; r < rows.length; r++) {
        const ch = (rows[r] ?? "").slice(2)[c >> 1];
        const code = ch && ch !== " " ? ch.charCodeAt(0) - 0x2800 : 0;
        for (let k = 0; k < 4; k++) {
          if (code & (bits[c & 1]?.[k] as number)) {
            const y = total - 1 - (r * 4 + k);
            lo = Math.min(lo, y);
            hi = Math.max(hi, y);
          }
        }
      }
      out.push([lo, hi]);
    }
    return out;
  }

  it("one smooth line across the full width: one peak, continuous, tails monotonic, at every width", () => {
    for (let width = 20; width <= 200; width += 7) {
      for (const level of [0, 0.3, 1]) {
        const s = steady(level, 1500);
        const c = ctx(width, 40);
        const lines = text(renderVoiceWave(s, c));
        const n = waveRows(c, "full");
        expect(lines).toHaveLength(n);
        const cells = Math.min(waveCells(width), width - 3);
        const ranges = rangesOf(lines, cells);
        // Drawn in every column, across the whole width (no gap, no blank edge).
        expect(ranges.every(([lo, hi]) => hi >= 0 && lo <= hi)).toBe(true);
        // Continuous: neighbouring columns touch or overlap vertically, so the line never breaks.
        for (let x = 0; x + 1 < ranges.length; x++) {
          const [alo, ahi] = ranges[x] as [number, number];
          const [blo, bhi] = ranges[x + 1] as [number, number];
          expect(blo).toBeLessThanOrEqual(ahi + 1);
          expect(alo).toBeLessThanOrEqual(bhi + 1);
        }
        // A single maximum; the tails only fall toward both edges.
        const tops = ranges.map((r) => r[1]);
        expect(unimodal(tops)).toBe(true);
        const h = waveHeights(s, cells, n);
        expect(unimodal(h)).toBe(true);
        expect(Math.min(...h)).toBe(0); // nothing below the baseline
        expect(Math.max(...h)).toBeLessThanOrEqual(n * 4 - 1);
        expect(Math.max(...h)).toBeGreaterThan(0);
        for (const l of lines) expect(l.length).toBeLessThanOrEqual(width - 1);
      }
    }
  });

  it("no flat run above the baseline longer than a tenth of the width (dot-grid quantization)", () => {
    for (const level of [0, 0.5, 1]) {
      const h = waveHeights(steady(level, 1500), waveCells(100), 2);
      let run = 1;
      let worst = 0;
      for (let x = 1; x < h.length; x++) {
        run = h[x] === h[x - 1] ? run + 1 : 1;
        if ((h[x] as number) > 0) worst = Math.max(worst, run);
      }
      expect(worst / h.length).toBeLessThan(0.12);
    }
  });

  it("a small bell: half-height width is about 26-34% of the width", () => {
    for (const level of [0, 0.4, 1]) {
      const s = steady(level, 1500);
      const h = waveHeights(s, waveCells(100), 2);
      const peak = Math.max(...h);
      const wide = h.filter((v) => v >= peak / 2).length / h.length;
      expect(wide).toBeGreaterThan(0.2);
      expect(wide).toBeLessThan(0.36);
      const at = h.indexOf(peak) + h.lastIndexOf(peak);
      expect(Math.abs(at / 2 / h.length - 0.5)).toBeLessThan(0.05);
    }
  });

  it("silent: rests at about 40% of the height and breathes; speaking reaches 100%", () => {
    const rest: number[] = [];
    for (let t = 0; t < 2500; t += 50) {
      const s = createWave(-1000);
      s.t = t;
      rest.push(Math.max(...waveHeights(s, waveCells(100), 2)) / 7);
    }
    expect(Math.min(...rest)).toBeGreaterThan(0.25);
    expect(Math.max(...rest)).toBeLessThan(0.55);
    expect(new Set(rest).size).toBeGreaterThan(1); // it moves
    const loud = steady(1, 1500);
    expect(Math.max(...waveHeights(loud, waveCells(100), 2)) / 7).toBeGreaterThan(0.95);
  });

  it("sigma widens by about 15% with level", () => {
    const wide = (level: number) => {
      const h = waveHeights(steady(level, 1500), 200, 40);
      const peak = Math.max(...h);
      return h.filter((v) => v >= peak / 2).length;
    };
    expect(wide(1) / wide(0)).toBeGreaterThan(1.08);
    expect(wide(1) / wide(0)).toBeLessThan(1.25);
  });
});

describe("level follower", () => {
  it("attacks fast (~40 ms) and releases slowly (~250 ms)", () => {
    const up = followLevel(0, 1, WAVE_ATTACK_MS);
    expect(up).toBeGreaterThan(0.6);
    expect(up).toBeLessThan(0.7);
    const down = followLevel(1, 0, WAVE_RELEASE_MS);
    expect(down).toBeGreaterThan(0.3);
    expect(down).toBeLessThan(0.45);
    // After 40 ms the rise is far ahead of the fall.
    expect(followLevel(0, 1, 40)).toBeGreaterThan(1 - followLevel(1, 0, 40) + 0.3);
  });

  it("is frame-rate independent", () => {
    let a = 0;
    for (let i = 0; i < 10; i++) a = followLevel(a, 1, 10);
    expect(followLevel(0, 1, 100)).toBeCloseTo(a, 6);
  });

  it("feeding at 30 fps tracks a burst and then falls back", () => {
    const s = createWave(0);
    for (let t = 33; t <= 330; t += 33) waveFeed(s, 1, t);
    expect(s.follower).toBeGreaterThan(0.95);
    for (let t = 363; t <= 1100; t += 33) waveFeed(s, 0, t);
    expect(s.follower).toBeLessThan(0.1);
  });
});

describe("choreography", () => {
  const widthOf = (s: WaveState) => waveHeights(s, 38, 2).filter((v) => v >= 0).length;
  const peak = (s: WaveState) => Math.max(...waveHeights(s, 38, 2));
  const at = (s: WaveState, t: number) => {
    s.t = t;
    return s;
  };

  it("appear: the line draws from the centre over 240 ms, then the bump rises over 180 ms", () => {
    const s = createWave(0);
    expect(waveHeights(at(s, 0), 38, 2).every((v) => v < 0)).toBe(true);
    expect(text(renderVoiceWave(s, ctx(80, 40))).every((l) => l.trim() === "")).toBe(true);
    const h = waveHeights(at(s, WAVE_LINE_MS / 4), 38, 2);
    const first = h.findIndex((v) => v >= 0);
    expect(first).toBeGreaterThan(10); // starts in the middle
    expect(h.length - 1 - h.findLastIndex((v) => v >= 0)).toBe(first); // symmetric
    const early = widthOf(s);
    expect(widthOf(at(s, WAVE_LINE_MS * 0.7))).toBeGreaterThan(early);
    // While the line draws the bump has not started: a flat line.
    expect(peak(at(s, WAVE_LINE_MS * 0.9))).toBe(0);
    expect(widthOf(at(s, WAVE_LINE_MS))).toBe(76);
    // Then it rises, and settles exactly on its silent height.
    const rest = peak(at(s, WAVE_LINE_MS + WAVE_RISE_MS + 200));
    expect(peak(at(s, WAVE_LINE_MS + WAVE_RISE_MS * 0.4))).toBeGreaterThan(0);
    expect(rest).toBeGreaterThanOrEqual(2);
    // easeOutBack: a small overshoot (about 6%) and an exact landing.
    const over = Math.max(...Array.from({ length: 100 }, (_, i) => easeOutBack(i / 99)));
    expect(over).toBeGreaterThan(1.04);
    expect(over).toBeLessThan(1.08);
    expect(easeOutBack(1)).toBe(1);
    expect(easeOutBack(0)).toBeCloseTo(0, 9);
  });

  it("the line fades in from the background: 8 steps in truecolor, 3 in 256, none at 16 or 0", () => {
    const fades = (depth: Depth) => {
      const out = new Set<string | undefined>();
      for (let t = 20; t < 200; t += 10) {
        const s = createWave(0);
        s.t = t;
        const row = renderVoiceWave(s, ctx(80, 40, { depth }))[1] ?? [];
        out.add(row.find((x) => x.style)?.style);
      }
      return out;
    };
    const tc = fades(24);
    expect(tc.size).toBeGreaterThan(3);
    expect(tc.size).toBeLessThanOrEqual(9);
    for (const x of tc) expect(x?.startsWith("fade:")).toBe(true);
    const c256 = fades(8);
    expect(c256.size).toBeLessThanOrEqual(4);
    for (const x of c256) expect(x).toMatch(/^fade:fg=#[0-9a-f]{6}@\d\/3$/);
    for (const x of fades(4)) expect(x?.startsWith("fade:")).toBe(false);
    expect([...fades(0)]).toEqual([undefined]);
  });

  it("release: the bump eases into the line over 200 ms and a highlight travels along it", () => {
    const s = steady(1, 1000);
    const before = peak(s);
    waveFinalize(s, 1000);
    expect(peak(at(s, 1100))).toBeLessThan(before);
    expect(peak(at(s, 1100))).toBeGreaterThan(0);
    expect(peak(at(s, 1000 + WAVE_FLATTEN_MS))).toBe(0);
    const rows = text(renderVoiceWave(at(s, 1400), ctx(80, 40)));
    expect(rows[1]?.trim()).toHaveLength(76);
    expect(rows[0]?.trim()).toBe("");
    // The band moves, and repeats every 900 ms.
    const spans = (t: number) => JSON.stringify(renderVoiceWave(at(s, t), ctx(80, 40))[1]);
    expect(spans(1300)).not.toBe(spans(1500));
    expect(spans(1300)).toBe(spans(1300 + WAVE_SWEEP_MS));
    // The band uses the brightest step; no colour, no band.
    expect(JSON.stringify(renderVoiceWave(at(s, 1500), ctx(80, 40))[1])).toContain(
      '"style":"text"',
    );
    expect(renderVoiceWave(at(s, 1500), ctx(80, 40, { depth: 0 }))[1]).toHaveLength(1);
  });

  it("transcribing stays visible for at least 250 ms even when the text lands at once", () => {
    const s = steady(0.5, 1000);
    waveFinalize(s, 1000);
    waveClose(s, 1010);
    expect(s.stage).toBe("finalizing");
    waveAdvance(s, 1200);
    expect(s.stage).toBe("finalizing");
    expect(waveLabel(s)).toBe("transcribing");
    waveAdvance(s, 1000 + WAVE_MIN_TRANSCRIBE_MS + 5);
    expect(s.stage).toBe("closing");
    expect(s.stageAt).toBe(1000 + WAVE_MIN_TRANSCRIBE_MS); // on time, not when the tick came
    // A late final text (after the minimum) exits at once.
    const late = steady(0.5, 1000);
    waveFinalize(late, 1000);
    waveClose(late, 1600);
    expect(late.stage).toBe("closing");
  });

  it("disappear: the line retracts toward the centre over 220 ms and fades; then the rows go", () => {
    const s = steady(0.6, 1000);
    waveFinalize(s, 1000);
    waveClose(s, 1400);
    expect(waveDone(at(s, 1400))).toBe(false);
    expect(renderVoiceWave(s, ctx(80, 40))).toHaveLength(2);
    const w0 = widthOf(s);
    const w1 = widthOf(at(s, 1400 + WAVE_EXIT_MS / 2));
    expect(w1).toBeLessThan(w0);
    expect(w1).toBeGreaterThan(0);
    const h = waveHeights(s, 38, 2);
    const first = h.findIndex((v) => v >= 0);
    expect(h.length - 1 - h.findLastIndex((v) => v >= 0)).toBe(first);
    expect(first).toBeGreaterThan(0); // the edges went first
    const exit = renderVoiceWave(s, ctx(80, 40))[1] ?? [];
    expect(exit.find((x) => x.style)?.style).toMatch(/^fade:/);
    for (const x of renderVoiceWave(s, ctx(80, 40, { depth: 0 }))[1] ?? []) {
      expect(x.style).toBeUndefined();
    }
    expect(waveDone(at(s, 1400 + WAVE_EXIT_MS - 1))).toBe(false);
    expect(waveDone(at(s, 1400 + WAVE_EXIT_MS))).toBe(true);
    expect(renderVoiceWave(s, ctx(80, 40))).toEqual([]);
  });

  it("cancel: a faster 160 ms exit with the Cancelled hint", () => {
    const s = steady(0.6, 1000);
    waveClose(s, 1000, true);
    expect(waveLabel(s)).toBe("cancelled");
    expect(waveDone(at(s, 1000 + WAVE_CANCEL_MS - 1))).toBe(false);
    expect(waveDone(at(s, 1000 + WAVE_CANCEL_MS))).toBe(true);
    // Cancelling while transcribing does not wait for the minimum time.
    const f = steady(0.6, 1000);
    waveFinalize(f, 1000);
    waveClose(f, 1050, true);
    expect(f.stage).toBe("closing");
  });

  it("the rows stay reserved the whole time: the count is constant until the exit ends", () => {
    const s = steady(0.5, 1000);
    const n = (t: number) => renderVoiceWave(at(s, t), ctx(80, 40)).length;
    expect(n(1000)).toBe(2);
    waveFinalize(s, 1000);
    for (const t of [1100, 1250, 1400]) expect(n(t)).toBe(2);
    waveClose(s, 1300);
    for (let t = 1300; t < 1300 + WAVE_EXIT_MS; t += 22) expect(n(t)).toBe(2);
    expect(n(1300 + WAVE_EXIT_MS)).toBe(0);
  });

  it("restart during the exit reverses smoothly: no jump in line or height", () => {
    const s = steady(0.6, 1000);
    waveFinalize(s, 1000);
    waveClose(s, 1400);
    at(s, 1510);
    const lineBefore = waveLine(s);
    waveRestart(s, 1510);
    expect(s.stage).toBe("live");
    expect(waveLine(s)).toBeCloseTo(lineBefore, 6);
    // ... and it appears again from there: the line completes, then the bump rises.
    let prev = waveLine(s);
    for (let t = 1510; t <= 1510 + WAVE_LINE_MS; t += 20) {
      const line = waveLine(at(s, t));
      expect(line).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = line;
    }
    expect(prev).toBe(1);
    expect(peak(at(s, 1510 + WAVE_LINE_MS + WAVE_RISE_MS + 100))).toBeGreaterThanOrEqual(2);
  });

  it("a very short hold: releasing before the appear ends finishes the line, then flattens", () => {
    const s = createWave(0);
    waveFeed(s, 0, 100);
    waveFinalize(s, 100);
    const lines: number[] = [];
    for (let t = 100; t <= 400; t += 25) lines.push(waveLine(at(s, t)));
    for (let i = 1; i < lines.length; i++) {
      expect(lines[i] as number).toBeGreaterThanOrEqual(lines[i - 1] as number);
    }
    expect(lines[lines.length - 1]).toBe(1);
    for (let t = 100; t <= 500; t += 25) {
      expect(renderVoiceWave(at(s, t), ctx(80, 40))).toHaveLength(2);
    }
  });

  it("resize mid-animation keeps the time: the shape re-scales, nothing restarts", () => {
    const s = steady(0.7, 1000);
    waveFinalize(s, 1000);
    at(s, 1100);
    for (const width of [100, 45, 120, 30, 80]) {
      const rows = renderVoiceWave(s, ctx(width, 30));
      expect(rows).toHaveLength(width <= 50 ? 1 : 2);
      for (const l of text(rows)) expect(l.length).toBeLessThanOrEqual(Math.max(width - 1, 3));
    }
    const share = (width: number) => {
      const h = waveHeights(steady(0.7, 1000), waveCells(width), 2);
      return h.indexOf(Math.max(...h)) / h.length;
    };
    expect(Math.abs(share(100) - share(200))).toBeLessThan(0.05);
    // Tiny sizes never throw; fewer than 12 rows drops the wave rows (the hint row remains).
    for (const width of [1, 2, 3, 5, 8]) {
      expect(() => renderVoiceWave(s, ctx(width, 30))).not.toThrow();
    }
    expect(renderVoiceWave(s, ctx(80, 11))).toEqual([]);
    expect(renderVoiceWave(s, ctx(80, 12))).toHaveLength(2);
  });
});

describe("fallbacks and colour", () => {
  it("ASCII (and basic unicode): only ASCII glyphs, rows fit", () => {
    for (const unicode of ["ascii", "basic"] as const) {
      for (const width of [30, 80, 120]) {
        const rows = text(renderVoiceWave(steady(0.7, 1500), ctx(width, 40, { unicode })));
        expect(/^[\x20-\x7e]*$/.test(rows.join(""))).toBe(true);
        const cells = Math.min(waveCells(width), width - 3);
        expect(rows.join("").includes("_")).toBe(true);
        for (const l of rows) expect(l.length).toBeLessThanOrEqual(cells + 2);
        for (const l of rows) expect(l.length).toBeLessThanOrEqual(width - 1);
      }
    }
  });

  it("ASCII: the arch rises once and falls once", () => {
    const rows = text(renderVoiceWave(steady(1, 1500), ctx(80, 40, { unicode: "ascii" })));
    const ramp = ".-'";
    const heightOf = (col: number) => {
      for (let r = 0; r < rows.length; r++) {
        const ch = (rows[r] as string)[col];
        if (ch && ch !== " " && !(r === rows.length - 1 && ch === "_")) {
          const i = ramp.indexOf(ch);
          return (rows.length - 1 - r) * 3 + (i < 0 ? 1 : i + 1);
        }
      }
      return 0;
    };
    const h = Array.from({ length: 76 }, (_, i) => heightOf(i + 2));
    expect(Math.max(...h)).toBeGreaterThan(3);
    expect(unimodal(h)).toBe(true);
  });

  /** Brightness step of a gradient style: text.muted 0 .. text 8. */
  const stepOfStyle = (style: string | undefined): number => {
    if (style === "text") return 8;
    if (style === "text.muted") return 0;
    const m = /^mix:text\.muted>text@(\d)\/8$/.exec(style ?? "");
    return m ? Number(m[1]) : -1;
  };
  const styled = (lines: ReturnType<typeof renderVoiceWave>) =>
    lines.flatMap((l) => l.filter((x) => x.style !== undefined));

  it("NO_COLOR (depth 0): glyphs only, no styles", () => {
    const lines = renderVoiceWave(steady(0.5, 1500), ctx(80, 40, { depth: 0 }));
    for (const l of lines) {
      expect(l).toHaveLength(1);
      expect(l[0]?.style).toBeUndefined();
    }
  });

  it("truecolor: a luminance gradient in at most 8+1 steps, brightest at the peak, symmetric", () => {
    const s = steady(1, 1500);
    const lines = renderVoiceWave(s, ctx(80, 40));
    const all = styled(lines);
    const steps = new Set(all.map((x) => x.style));
    expect(steps.size).toBeGreaterThan(3);
    expect(steps.size).toBeLessThanOrEqual(9);
    for (const x of steps) expect(stepOfStyle(x)).toBeGreaterThanOrEqual(0);
    // Per column (across both rows): rises toward the peak and falls after it, symmetric.
    const byCol = new Map<number, number>();
    for (const l of lines) {
      let col = 0;
      for (const sp of l) {
        for (const ch of sp.text) {
          if (ch !== " " && sp.style) byCol.set(col - 2, stepOfStyle(sp.style));
          col++;
        }
      }
    }
    const cols = [...byCol.keys()].sort((x, y) => x - y);
    const mid = 38;
    expect(Math.max(...byCol.values())).toBe(8);
    for (let k = 1; k < cols.length; k++) {
      const [c0, c1] = [cols[k - 1] as number, cols[k] as number];
      const [v0, v1] = [byCol.get(c0) as number, byCol.get(c1) as number];
      if (c1 <= mid - 4) expect(v1).toBeGreaterThanOrEqual(v0 - 1);
      if (c0 >= mid + 4) expect(v1).toBeLessThanOrEqual(v0 + 1);
    }
    expect(byCol.get(cols[0] as number)).toBeLessThanOrEqual(1);
    expect(byCol.get(cols[cols.length - 1] as number)).toBeLessThanOrEqual(1);
    const bright = cols.filter((c) => (byCol.get(c) as number) >= 7);
    expect(
      Math.abs((bright[0] as number) + (bright[bright.length - 1] as number) - 2 * mid),
    ).toBeLessThan(10);
  });

  it("256 colours: a 3-step gray ramp (255/250/244 dark, 232/238/245 light); 16: white or black", () => {
    const set = (c: RenderCtx) =>
      new Set(styled(renderVoiceWave(steady(1, 1500), c)).map((x) => x.style));
    const dark256 = set(ctx(80, 40, { depth: 8 }));
    expect(dark256.size).toBeLessThanOrEqual(3);
    for (const x of dark256) expect(["fg=#eeeeee", "fg=#bcbcbc", "fg=#808080"]).toContain(x);
    const light = getTheme("github-light");
    const light256 = set({ ...ctx(80, 40, { depth: 8 }), theme: light });
    for (const x of light256) expect(["fg=#080808", "fg=#444444", "fg=#8a8a8a"]).toContain(x);
    for (const x of set(ctx(80, 40, { depth: 4 })))
      expect(["fg=white", "fg=brightBlack"]).toContain(x);
    for (const x of set({ ...ctx(80, 40, { depth: 4 }), theme: light })) {
      expect(["fg=black", "fg=brightBlack"]).toContain(x);
    }
  });

  it("dark themes get a white gradient, light themes a dark one, and the dimmest step keeps 3:1", () => {
    for (const name of ["rylow-dark", "oled", "catppuccin-latte", "github-light"]) {
      const theme = getTheme(name);
      const light = isLightTheme(theme);
      expect(light).toBe(name === "catppuccin-latte" || name === "github-light");
      const resolver = new ThemeResolver({ theme, colorDepth: 24 });
      const bg = resolver.resolveStyle("bg")?.bg as string;
      const bgHex = resolveColorRgb(bg, theme.palette);
      expect(bgHex).not.toBeNull();
      const hex = (style: string): string => {
        const fg = resolver.resolveStyle(style)?.fg as string;
        const c = resolveColorRgb(fg, theme.palette) as { r: number; g: number; b: number };
        return `#${[c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
      };
      const bgRgb = bgHex as { r: number; g: number; b: number };
      const bgStr = `#${[bgRgb.r, bgRgb.g, bgRgb.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
      const peak = hex(waveStepStyle(8, 24, light) as string);
      const tail = hex(waveStepStyle(0, 24, light) as string);
      expect(contrastRatio(tail, bgStr)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(peak, bgStr)).toBeGreaterThan(contrastRatio(tail, bgStr));
      const lum = (h: string) => parseHex(h)?.r ?? 0;
      if (light) expect(lum(peak)).toBeLessThan(lum(bgStr));
      else expect(lum(peak)).toBeGreaterThan(lum(bgStr));
      // The rendered wave uses these tokens only (no literal colours in truecolor).
      const used = styled(renderVoiceWave(steady(1, 1500), { ...ctx(80, 40), theme }));
      for (const x of used) expect(stepOfStyle(x.style)).toBeGreaterThanOrEqual(0);
    }
  });

  it("every style of an appear, release and exit frame resolves to a colour on every theme", () => {
    const frames: WaveState[] = [];
    const appear = createWave(0);
    appear.t = 120;
    frames.push(appear);
    const rel = steady(0.8, 1000);
    waveFinalize(rel, 1000);
    rel.t = 1300;
    frames.push(rel);
    const exit = steady(0.8, 1000);
    waveClose(exit, 1000);
    exit.t = 1100;
    frames.push(exit);
    for (const name of ["rylow-dark", "oled", "catppuccin-latte", "github-light"]) {
      for (const depth of [24, 8, 4] as const) {
        const resolver = new ThemeResolver({ theme: getTheme(name), colorDepth: depth });
        for (const f of frames) {
          const c = { ...ctx(80, 40, { depth }), theme: getTheme(name) };
          for (const sp of styled(renderVoiceWave(f, c))) {
            expect(resolver.resolveStyle(sp.style)?.fg, sp.style).toBeDefined();
          }
        }
      }
    }
  });

  it("spans carry a foreground only, so a painted background shows through", () => {
    for (const l of renderVoiceWave(steady(1, 1500), ctx(120, 40))) {
      for (const sp of l) expect(sp.style?.includes("bg")).toBeFalsy();
      expect(l.length).toBeLessThanOrEqual(20); // bounded bytes
    }
  });

  it("reduced: a still arch in 3 height steps, at most 2 rows", () => {
    const heights = new Set<number>();
    const s = createWave(0, "reduced");
    let t = 0;
    for (let i = 0; i < 100; i++) {
      t += 100;
      waveFeed(s, (i % 20) / 20, t);
      expect(renderVoiceWave(s, ctx(100, 40))).toHaveLength(2);
      heights.add(Math.max(...waveHeights(s, waveCells(100), 2)));
    }
    expect(heights.size).toBeLessThanOrEqual(3);
    // No breathing, no drift: the same level draws the same thing at any time.
    const a = text(renderVoiceWave({ ...s, t: 5000 }, ctx(100, 40)));
    const b = text(renderVoiceWave({ ...s, t: 5731 }, ctx(100, 40)));
    expect(a).toEqual(b);
  });
});

describe("determinism", () => {
  it("same time and level: same lines", () => {
    const a = renderVoiceWave(steady(0.42, 1234), ctx(90, 30));
    const b = renderVoiceWave(steady(0.42, 1234), ctx(90, 30));
    expect(a).toEqual(b);
  });

  it("render code never reads the wall clock or a random source", () => {
    const src = fs.readFileSync(
      new URL("../src/components/voice-wave.ts", import.meta.url),
      "utf8",
    );
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/Math\.random|Date\.now|performance\.now|new Date/);
  });
});

describe("golden frames (80 columns)", () => {
  const dump = (s: WaveState, c: RenderCtx) =>
    `${renderVoiceWave(s, c)
      .map(
        (l) =>
          `${[...new Set(l.map((x) => x.style ?? "-"))].join(",").padEnd(40)}|${l.map((x) => x.text).join("")}`,
      )
      .join(String.fromCharCode(10))}${String.fromCharCode(10)}`;
  const samples: Array<[string, () => WaveState]> = [
    ["silent", () => steady(0, 1500)],
    ["medium", () => steady(0.25, 1500)],
    ["loud", () => steady(1, 1500)],
    [
      "finalizing",
      () => {
        const s = steady(1, 1500);
        waveFinalize(s, 1500);
        s.t = 1500 + WAVE_FLATTEN_MS + 150;
        return s;
      },
    ],
    [
      "release",
      () => {
        const s = steady(1, 1500);
        waveFinalize(s, 1500);
        s.t = 1600;
        return s;
      },
    ],
    [
      "exit",
      () => {
        const s = steady(0.5, 1500);
        waveFinalize(s, 1500);
        waveClose(s, 1800);
        s.t = 1800 + 110;
        return s;
      },
    ],
    [
      "grow",
      () => {
        const s = createWave(0);
        waveFeed(s, 0.5, 100);
        return s;
      },
    ],
  ];
  for (const [name, make] of samples) {
    it(`truecolor ${name}`, async () => {
      await expect(dump(make(), ctx(80, 40))).toMatchFileSnapshot(
        `golden/voice-wave-${name}-80.txt`,
      );
    });
    it(`ascii ${name}`, async () => {
      await expect(dump(make(), ctx(80, 40, { unicode: "ascii", depth: 0 }))).toMatchFileSnapshot(
        `golden/voice-wave-${name}-80-ascii.txt`,
      );
    });
  }
  it("narrow: one row at 40 columns", async () => {
    await expect(dump(steady(1, 1500), ctx(40, 40))).toMatchFileSnapshot(
      "golden/voice-wave-loud-40.txt",
    );
  });
});
