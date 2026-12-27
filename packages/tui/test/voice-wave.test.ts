import * as fs from "node:fs";
import { describe, expect, it } from "vitest";
import type { RenderCtx } from "../src/components/types.js";
import {
  createWave,
  followLevel,
  renderVoiceWave,
  WAVE_ATTACK_MS,
  WAVE_COLLAPSE_MS,
  WAVE_FLATTEN_MS,
  WAVE_GROW_MS,
  WAVE_RELEASE_MS,
  type WaveState,
  waveCells,
  waveClose,
  waveDone,
  waveFeed,
  waveFinalize,
  waveHeights,
  waveRows,
} from "../src/components/voice-wave.js";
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

describe("transitions", () => {
  const widthOf = (s: WaveState) => waveHeights(s, 38, 2).filter((v) => v >= 0).length;

  it("start: grows from the centre outwards over 180 ms", () => {
    const s = createWave(0);
    s.t = 0;
    expect(waveHeights(s, 38, 2).every((v) => v < 0)).toBe(true);
    expect(text(renderVoiceWave(s, ctx(80, 40))).every((l) => l.trim() === "")).toBe(true);
    s.t = WAVE_GROW_MS / 3;
    const early = widthOf(s);
    const h = waveHeights(s, 38, 2);
    const first = h.findIndex((v) => v >= 0);
    expect(first).toBeGreaterThan(10); // starts in the middle
    expect(h.length - 1 - h.findLastIndex((v) => v >= 0)).toBe(first); // symmetric growth
    s.t = WAVE_GROW_MS * 0.7;
    const later = widthOf(s);
    s.t = WAVE_GROW_MS;
    expect(early).toBeGreaterThan(0);
    expect(later).toBeGreaterThan(early);
    expect(widthOf(s)).toBe(76);
  });

  it("finalizing: the arch eases to a flat line over 200 ms", () => {
    const s = steady(1, 1000);
    const top = (x: WaveState) => Math.max(...waveHeights(x, 38, 2));
    const before = top(s);
    waveFinalize(s, 1000);
    s.t = 1100;
    const mid = top(s);
    s.t = 1000 + WAVE_FLATTEN_MS;
    expect(before).toBeGreaterThan(5);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(before);
    expect(top(s)).toBe(0);
    // The line is still drawn, full width.
    const rows = text(renderVoiceWave(s, ctx(80, 40)));
    expect(rows[1]?.trim()).toHaveLength(76);
    expect(rows.slice(0, 1).every((r) => r.trim() === "")).toBe(true);
  });

  it("finalizing pulses the line's color softly", () => {
    const s = steady(0, 1000);
    waveFinalize(s, 1000);
    const styleAt = (t: number) => {
      s.t = t;
      return renderVoiceWave(s, ctx(80, 40))[1]?.[0]?.style;
    };
    const seen = new Set([1000, 1150, 1300, 1450, 1600, 1800].map(styleAt));
    expect(seen.size).toBeGreaterThan(1);
  });

  it("stop: collapses to the centre over 120 ms and then the rows go", () => {
    const s = steady(0.6, 1000);
    waveClose(s, 1000);
    s.t = 1000;
    expect(waveDone(s)).toBe(false);
    expect(renderVoiceWave(s, ctx(80, 40))).toHaveLength(2);
    const w0 = widthOf(s);
    s.t = 1000 + WAVE_COLLAPSE_MS / 2;
    expect(widthOf(s)).toBeLessThan(w0);
    expect(widthOf(s)).toBeGreaterThan(0);
    s.t = 1000 + WAVE_COLLAPSE_MS;
    expect(waveDone(s)).toBe(true);
    expect(renderVoiceWave(s, ctx(80, 40))).toEqual([]);
  });

  it("the row count stays the same through every stage (the composer moves only twice)", () => {
    const s = steady(0.5, 1000);
    const n = () => renderVoiceWave(s, ctx(80, 40)).length;
    expect(n()).toBe(2);
    waveFinalize(s, 1000);
    s.t = 1200;
    expect(n()).toBe(2);
    waveClose(s, 1300);
    s.t = 1350;
    expect(n()).toBe(2);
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

  it("NO_COLOR (depth 0): glyphs only, no styles", () => {
    const lines = renderVoiceWave(steady(0.5, 1500), ctx(80, 40, { depth: 0 }));
    for (const l of lines) for (const sp of l) expect(sp.style).toBeUndefined();
  });

  it("color ladders: truecolor gradient (<= 16 steps), 256 three steps, 16 accent only", () => {
    const styles = (depth: Depth) =>
      new Set(
        renderVoiceWave(steady(0.5, 1500), ctx(80, 40, { depth })).flatMap((l) =>
          l.map((x) => x.style),
        ),
      );
    const tc = styles(24);
    expect(tc.size).toBeGreaterThan(1);
    expect(tc.size).toBeLessThanOrEqual(16);
    for (const x of tc) {
      expect(x === "accent" || x?.startsWith("mix:accent.secondary>accent@")).toBe(true);
    }
    expect(styles(8).size).toBeLessThanOrEqual(3);
    expect([...styles(4)]).toEqual(["accent"]);
  });

  it("every row is one span (bounded bytes) with a foreground only (painted bg stays)", () => {
    for (const l of renderVoiceWave(steady(1, 1500), ctx(120, 40))) {
      expect(l).toHaveLength(1);
      expect(l[0]?.style?.includes("bg")).toBeFalsy();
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
      .map((l) => `${(l[0]?.style ?? "-").padEnd(36)}|${l[0]?.text ?? ""}`)
      .join("\n")}\n`;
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
