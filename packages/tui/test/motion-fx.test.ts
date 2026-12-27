import { describe, expect, it } from "vitest";
import { rylowDarkTheme } from "../src/index.js";
import {
  fadeLevel,
  fadeLines,
  flashStyle,
  scannerHead,
  scannerSpans,
  shimmerIntensity,
  shimmerPeriod,
  shimmerSpans,
  stallNext,
  stallStyle,
} from "../src/motion/fx.js";
import { ThemeResolver } from "../src/theme/resolver.js";

const ESC = String.fromCharCode(27);
const text = (spans: { text: string }[]) => spans.map((s) => s.text).join("");

describe("motion effects (UX2-M02)", () => {
  it("shimmer keeps the label text and merges equal levels into runs", () => {
    const spans = shimmerSpans("Thinking…", 12, { shimmer: "truecolor" });
    expect(text(spans)).toBe("Thinking…");
    expect(spans.length).toBeLessThan(9);
    const styles = new Set(spans.map((s) => s.style));
    // 8 quantized levels at most (level 0 is the plain base style).
    expect(styles.size).toBeLessThanOrEqual(8);
  });

  it("shimmer is a raised cosine: peak at the centre, zero at the band edge", () => {
    expect(shimmerIntensity(5, 5)).toBeCloseTo(1);
    expect(shimmerIntensity(6, 5)).toBeCloseTo(0.75);
    expect(shimmerIntensity(8, 5)).toBe(0);
    expect(shimmerPeriod(8)).toBe(28);
  });

  it("shimmer has no band while the sweep is in its padding", () => {
    const spans = shimmerSpans("Working…", 0, { shimmer: "truecolor" });
    expect(spans).toEqual([{ text: "Working…", style: "text.muted" }]);
  });

  it("256 colors use 3 levels, none leaves the label plain", () => {
    const styles = new Set<string>();
    for (let step = 0; step < shimmerPeriod(9); step++) {
      for (const s of shimmerSpans("Thinking…", step, { shimmer: "256" }))
        styles.add(s.style ?? "");
    }
    expect(styles.size).toBeLessThanOrEqual(3);
    expect(shimmerSpans("Thinking…", 12, { shimmer: "none" })).toEqual([
      { text: "Thinking…", style: "text.muted" },
    ]);
  });

  it("stall eases toward 1 by 10 percent of the gap per tick and snaps at the end", () => {
    let k = 0;
    k = stallNext(k);
    expect(k).toBeCloseTo(0.1);
    for (let i = 0; i < 60; i++) k = stallNext(k);
    expect(k).toBe(1);
    expect(stallStyle(0)).toBe("text.muted");
    expect(stallStyle(1)).toBe("mix:text.muted>warning@8/8");
  });

  it("scanner head bounces with holds at both ends and the bar is 8 cells", () => {
    const heads = Array.from({ length: 22 }, (_, i) => scannerHead(i).pos);
    expect(heads.slice(0, 8)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(heads.slice(8, 11)).toEqual([7, 7, 7]);
    expect(heads.slice(11, 19)).toEqual([7, 6, 5, 4, 3, 2, 1, 0]);
    expect(heads.slice(19)).toEqual([0, 0, 0]);
    for (const ascii of [false, true]) {
      expect([...text(scannerSpans(5, ascii))]).toHaveLength(8);
    }
    expect(text(scannerSpans(5, true))).toMatch(/^[#.]{8}$/);
  });

  it("flash goes bright to settled; 16 colors only bold; none nothing", () => {
    expect(flashStyle("tool.success", 0, { flash: "color" })).toBe(
      "mix:text>tool.success@0/8+text.bold",
    );
    expect(flashStyle("tool.success", 1, { flash: "color" })).toBe("tool.success");
    expect(flashStyle("tool.success", 0.3, { flash: "bold" })).toBe("tool.success+text.bold");
    expect(flashStyle("tool.success", 0, { flash: "none" })).toBe("tool.success");
  });

  it("fade-in never starts empty, eases out and ends at 8 within the duration", () => {
    expect(fadeLevel(0, 120)).toBeGreaterThanOrEqual(1);
    const steps = [0, 40, 80, 120].map((t) => fadeLevel(t, 120));
    expect(steps[3]).toBe(8);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(steps[0]).toBeGreaterThanOrEqual(1);
    // easeOutCubic: most of the change comes first.
    expect(fadeLevel(40, 120)).toBeGreaterThanOrEqual(5);
    expect(fadeLines([[{ text: "x", style: "text" }]], 8)[0]?.[0]?.style).toBe("text");
    expect(fadeLines([[{ text: "x", style: "tool.name+text.bold" }]], 3)[0]?.[0]?.style).toBe(
      "fade:tool.name~text.bold@3/8",
    );
  });

  it("the theme resolver draws mix and fade styles as truecolor, 256 and 16-color safe output", () => {
    const tc = new ThemeResolver({ theme: rylowDarkTheme, colorDepth: 24 });
    const mid = tc.formatText("a", "mix:text.muted>text@4/7");
    expect(mid).toMatch(new RegExp(`${ESC}\\[38;2;\\d+;\\d+;\\d+m`));
    const faded = tc.formatText("a", "fade:text@2/8");
    // Mostly background: dark, far from the full text colour (230,232,238).
    const m = /38;2;(\d+);(\d+);(\d+)m/.exec(faded);
    expect(Number(m?.[1])).toBeLessThan(90);
    const c256 = new ThemeResolver({ theme: rylowDarkTheme, colorDepth: 8 });
    expect(c256.formatText("a", "mix:text.muted>text@1/2")).toMatch(
      new RegExp(`${ESC}\\[38;5;\\d+m`),
    );
    // Unknown references never throw and never hide text.
    expect(tc.formatText("a", "mix:nope>nada@1/2")).toContain("a");
  });
});
