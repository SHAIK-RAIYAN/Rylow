import { describe, expect, it } from "vitest";
import {
  composerComponent,
  createComposerState,
  getComposerCursorPosition,
} from "../src/components/composer.js";
import type { RenderCtx } from "../src/components/types.js";
import { lineWidth } from "../src/components/utils.js";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import type { Line } from "../src/renderer/interface.js";
import { rylowDarkTheme } from "../src/theme/index.js";
import { createVirtualTerm, ttyCaps } from "./helpers/virtual-term.js";

const ctx = (width: number, density?: "compact"): RenderCtx => ({
  width,
  density,
  theme: rylowDarkTheme,
  caps: {
    synchronizedOutput: false,
    kittyKeyboard: false,
    bracketedPaste: false,
    hyperlinks: false,
    colorDepth: 0,
    unicode: "full",
  },
});

const text = (line: Line | undefined) => (line ?? []).map((s) => s.text).join("");

describe("one cursor, grapheme-safe (P05-T12)", () => {
  it("the composer draws no cursor glyph; the hardware cursor marks the position", () => {
    for (const density of [undefined, "compact"] as const) {
      const state = createComposerState();
      state.buffer = "a😀b";
      state.cursor = 1; // before the emoji
      const lines = composerComponent.render(state, ctx(40, density));
      const all = lines.flat();
      expect(all.some((s) => s.style === "prompt.cursor")).toBe(false);
      expect(lines.map(text).join("\n")).not.toContain("▏");
      // The emoji is drawn whole (no split surrogate pair).
      expect(lines.map(text).join("\n")).toContain("a😀b");
    }
  });

  it("a cursor at the end of a full line does not widen the box", () => {
    const state = createComposerState();
    state.buffer = "x".repeat(200);
    state.cursor = state.buffer.length;
    for (const line of composerComponent.render(state, ctx(40))) {
      expect(lineWidth(line)).toBe(39);
    }
    const pos = getComposerCursorPosition(state, ctx(40));
    expect(pos?.col).toBeLessThan(39);
  });

  it("a cursor-only move writes just a cursor move, not a redraw", async () => {
    const vt = createVirtualTerm(40, 10);
    let written = "";
    const out = Object.assign(Object.create(vt.out), {
      write: (s: string) => {
        written += s;
        return vt.out.write(s);
      },
    });
    const r = new PiTuiRenderer(ttyCaps({ synchronizedOutput: true }), {
      stdout: out,
      cols: 40,
      rows: 10,
    });
    await r.start();
    const live: Line[] = [[{ text: "one" }], [{ text: "two" }], [{ text: "three" }]];
    r.render({ committed: [], live, cursor: { row: 0, col: 1 } });
    written = "";
    r.render({ committed: [], live, cursor: { row: 2, col: 3 } });
    expect(written).toBe("\x1b[?2026h\x1b[2B\x1b[4G\x1b[?2026l");
    written = "";
    r.render({ committed: [], live, cursor: { row: 2, col: 3 } });
    expect(written).toBe("");
    await vt.flush();
    expect(vt.cursor()).toEqual({ x: 3, y: 2 });
    expect(vt.content()).toEqual(["one", "two", "three"]);
  });
});
