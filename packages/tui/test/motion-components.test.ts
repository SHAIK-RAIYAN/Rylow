import { describe, expect, it } from "vitest";
import { renderSpinnerLine, spinnerGlyph } from "../src/components/spinner.js";
import { toolCardComponent } from "../src/components/tool-card.js";
import type { RenderCtx } from "../src/components/types.js";
import { resolveMotionProfile } from "../src/motion/profile.js";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { getTheme } from "../src/theme/themes/index.js";
import { createVirtualTerm, ttyCaps } from "./helpers/virtual-term.js";

type Depth = 0 | 4 | 8 | 24;

function ctx(
  depth: Depth,
  unicode: "full" | "basic" | "ascii",
  setting: "full" | "reduced" | "off",
  over: Partial<RenderCtx> = {},
): RenderCtx {
  const caps = {
    colorDepth: depth,
    unicode,
    kittyKeyboard: false,
    synchronizedOutput: false,
    bracketedPaste: false,
    hyperlinks: false,
  };
  return {
    width: 80,
    theme: getTheme("rylow-dark"),
    caps,
    motion: resolveMotionProfile({ caps, env: {}, setting }),
    tick: 0,
    ...over,
  };
}

const text = (line: { text: string }[]) => line.map((s) => s.text).join("");
const styles = (line: { style?: string | undefined }[]) =>
  new Set(line.map((s) => s.style).filter(Boolean));

describe("spinner glyph by motion profile (UX2-M02)", () => {
  it("full: braille dots; basic and ascii unicode: the ASCII line", () => {
    const frames = (c: RenderCtx) =>
      Array.from({ length: 10 }, (_, i) => spinnerGlyph({ ...c, tick: i }));
    expect(frames(ctx(24, "full", "full"))).toEqual([..."⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"]);
    expect(frames(ctx(24, "basic", "full")).slice(0, 4)).toEqual(["|", "/", "-", "\\"]);
    expect(frames(ctx(24, "ascii", "full")).slice(0, 4)).toEqual(["|", "/", "-", "\\"]);
  });

  it("reduced: one still glyph; off: none", () => {
    for (const tick of [0, 3, 9]) {
      expect(spinnerGlyph({ ...ctx(24, "full", "reduced"), tick })).toBe("•");
    }
    expect(spinnerGlyph(ctx(24, "full", "off"))).toBe("");
  });

  it("the working row keeps its brand glyph still in reduced mode and drops it in off", () => {
    const reduced = renderSpinnerLine({ elapsedMs: 4000 }, ctx(24, "full", "reduced", { tick: 5 }));
    expect(text(reduced)).toBe("✻ Working… 4s · esc to interrupt");
    const off = renderSpinnerLine({ elapsedMs: 4000 }, ctx(24, "full", "off"));
    expect(text(off)).toBe("Working… 4s · esc to interrupt");
  });
});

describe("working label shimmer and stall (UX2-M02)", () => {
  const label = (c: RenderCtx) => renderSpinnerLine({ label: "Thinking", elapsedMs: 0 }, c);

  it("truecolor: a moving band of up to 8 quantized levels over the label only", () => {
    const seen = new Set<string>();
    for (let step = 0; step < 40; step++) {
      const line = label(ctx(24, "full", "full", { fx: { shimmerStep: step } }));
      expect(text(line)).toMatch(/Thinking… 0s/);
      for (const s of styles(line)) if (s.startsWith("mix:")) seen.add(s);
    }
    expect(seen.size).toBeGreaterThanOrEqual(3);
    expect(seen.size).toBeLessThanOrEqual(7);
  });

  it("256 colors: 3 levels at most; 16 colors, NO_COLOR, reduced and off: no shimmer at all", () => {
    const seen = new Set<string>();
    for (let step = 0; step < 40; step++) {
      for (const s of styles(label(ctx(8, "full", "full", { fx: { shimmerStep: step } })))) {
        if (s.startsWith("mix:")) seen.add(s);
      }
    }
    expect(seen.size).toBeLessThanOrEqual(2);
    expect(seen.size).toBeGreaterThan(0);
    for (const c of [
      ctx(4, "full", "full", { fx: { shimmerStep: 12 } }),
      ctx(0, "full", "full", { fx: { shimmerStep: 12 } }),
      ctx(24, "full", "reduced", { fx: { shimmerStep: 12 } }),
      ctx(24, "full", "off", { fx: { shimmerStep: 12 } }),
    ]) {
      expect([...styles(label(c))].some((s) => s?.startsWith("mix:"))).toBe(false);
    }
  });

  it("stall: the label drifts to the warning colour (ramp in truecolor, a switch in 16 colors)", () => {
    const tc = label(ctx(24, "full", "full", { fx: { stall: 0.5 } }));
    expect(styles(tc)).toContain("mix:text.muted>warning@4/8");
    expect([...styles(tc)].some((s) => s?.startsWith("mix:text.muted>text"))).toBe(false);
    expect(styles(label(ctx(4, "full", "full", { fx: { stall: 0.4 } })))).toContain("text.muted");
    expect(styles(label(ctx(4, "full", "full", { fx: { stall: 0.6 } })))).toContain("warning");
    // NO_COLOR: nothing to colour.
    expect(styles(label(ctx(0, "full", "full", { fx: { stall: 1 } })))).toContain("text.muted");
  });
});

describe("tool row motion (UX2-M04)", () => {
  const running = (ms: number) => ({
    name: "shell",
    state: "running" as const,
    args: { command: "npm test" },
    elapsedMs: ms,
  });
  const head = (c: RenderCtx, ms: number) =>
    text(toolCardComponent.render(running(ms), c)[0] ?? []);

  it("live time counts whole seconds, and shows only after the first", () => {
    const c = ctx(24, "full", "full");
    expect(head(c, 400)).not.toMatch(/\d+s$/);
    expect(head(c, 2600)).toMatch(/ 2s$/);
    // Legacy path (no motion profile) keeps its tenths.
    const legacy: RenderCtx = { ...c, motion: undefined };
    expect(head(legacy, 2600)).toMatch(/2\.6s$/);
  });

  it("after 3 s a colour terminal shows an 8-cell scanner that moves", () => {
    const at = (step: number) =>
      text(
        toolCardComponent.render(
          running(4000),
          ctx(24, "full", "full", { fx: { scanStep: step } }),
        )[0] ?? [],
      );
    expect(head(ctx(24, "full", "full"), 2900)).not.toMatch(/[■⬝]{8}/);
    expect(at(2)).toMatch(/[■⬝]{8}/);
    expect(at(2)).not.toBe(at(5));
    expect(at(0).length).toBe(at(9).length);
  });

  it("ASCII terminals get an ASCII scanner; 16 colors get a spinner instead; reduced gets neither", () => {
    const row = (c: RenderCtx) => text(toolCardComponent.render(running(4000), c)[0] ?? []);
    expect(row(ctx(8, "ascii", "full", { fx: { scanStep: 3 } }))).toMatch(/[#.]{8}/);
    const c16 = row(ctx(4, "full", "full", { tick: 2 }));
    expect(c16).not.toMatch(/[■⬝]{4}/);
    expect(c16.startsWith("⠹ ")).toBe(true);
    const reduced = row(ctx(24, "full", "reduced"));
    expect(reduced).not.toMatch(/[■⬝#]{8}/);
    expect(reduced.startsWith("● ")).toBe(true);
  });

  it("a finished glyph flashes from bright to its colour; reduced and off never flash", () => {
    const done = { name: "shell", state: "succeeded" as const, elapsedMs: 900, summary: "exit 0" };
    const glyphStyle = (c: RenderCtx) => toolCardComponent.render(done, c)[0]?.[0]?.style;
    expect(glyphStyle(ctx(24, "full", "full", { fx: { flash: 0 } }))).toBe(
      "mix:text>tool.success@0/8+text.bold",
    );
    expect(glyphStyle(ctx(24, "full", "full", { fx: { flash: 1 } }))).toBe("tool.success");
    expect(glyphStyle(ctx(24, "full", "full"))).toBe("tool.success");
    expect(glyphStyle(ctx(4, "full", "full", { fx: { flash: 0 } }))).toBe("tool.success+text.bold");
    expect(glyphStyle(ctx(24, "full", "reduced", { fx: { flash: 0 } }))).toBe("tool.success");
    expect(glyphStyle(ctx(24, "full", "off", { fx: { flash: 0 } }))).toBe("tool.success");
  });
});

describe("inline renderer redraws only changed rows (UX2-M06)", () => {
  it("a spinner tick writes one row, not the live region, and the screen stays right", async () => {
    const vt = createVirtualTerm(40, 10);
    const writes: string[] = [];
    const out = vt.out;
    const orig = out.write;
    out.write = (s: string) => {
      writes.push(s);
      return orig(s);
    };
    const r = new PiTuiRenderer(ttyCaps({ unicode: "full" }), { stdout: out, cols: 40, rows: 10 });
    await r.start({ mode: "inline" });
    const frame = (tick: number) => ({
      committed: [[{ text: "HEADER" }]],
      live: [
        [{ text: `row-a ${"x".repeat(20)}` }],
        [{ text: `${"⠋⠙⠹"[tick % 3]} spinner` }],
        [{ text: "row-c" }],
        [{ text: "status" }],
      ],
      cursor: { row: 0, col: 3 },
    });
    r.render(frame(0));
    await vt.flush();
    writes.length = 0;
    r.render(frame(1));
    await vt.flush();
    const bytes = writes.join("");
    expect(bytes).toContain("⠙ spinner");
    expect(bytes).not.toContain("row-a");
    expect(bytes).not.toContain("status");
    expect(bytes).not.toContain("\x1b[0J");
    expect(vt.content()).toEqual([
      "HEADER",
      `row-a ${"x".repeat(20)}`,
      "⠙ spinner",
      "row-c",
      "status",
    ]);
    expect(vt.cursor()).toEqual({ x: 3, y: 1 });

    // Nothing changed: nothing written but (at most) the cursor.
    writes.length = 0;
    r.render(frame(1));
    expect(writes.join("")).not.toContain("spinner");
    await r.stop();
  });
});
