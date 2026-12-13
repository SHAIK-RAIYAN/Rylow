import { describe, expect, it } from "vitest";
import { toolCardComponent } from "../src/components/tool-card.js";
import type { RenderCtx } from "../src/components/types.js";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { getTheme } from "../src/theme/themes/index.js";
import { createVirtualTerm, ttyCaps } from "./helpers/virtual-term.js";

function ctx(over: Partial<RenderCtx>, unicode: "full" | "ascii" = "full"): RenderCtx {
  return {
    width: 40,
    theme: getTheme("rylow-dark"),
    caps: {
      colorDepth: 0,
      unicode,
      kittyKeyboard: false,
      synchronizedOutput: false,
      bracketedPaste: false,
      hyperlinks: false,
    },
    ...over,
  };
}

async function animate(unicode: "full" | "ascii", over: Partial<RenderCtx>, ticks: number) {
  const vt = createVirtualTerm(40, 8);
  const r = new PiTuiRenderer(ttyCaps({ unicode }), { stdout: vt.out, cols: 40, rows: 8 });
  await r.start();
  const rows: string[] = [];
  for (let tick = 0; tick < ticks; tick++) {
    r.render({
      committed: [[{ text: "HEADER" }]],
      live: toolCardComponent.render(
        { name: "shell", state: "running", args: { command: "npm test" }, elapsedMs: tick * 80 },
        ctx({ ...over, tick }, unicode),
      ),
    });
    await vt.flush();
    // Exactly the committed line and one card row: a tick never adds or leaves rows.
    expect(vt.content()).toHaveLength(2);
    rows.push(vt.content()[1] ?? "");
  }
  return rows;
}

describe("spinner animation on a virtual terminal (P12-T05)", () => {
  it("each tick redraws the one card row with the next frame", async () => {
    const rows = await animate("full", {}, 11);
    expect(rows.map((r) => r.slice(2, 3))).toEqual([..."⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⠋"]);
    expect(rows[0]).toContain("shell  npm test");
  });

  it("ASCII frames are | / - \\", async () => {
    const rows = await animate("ascii", {}, 5);
    expect(rows.map((r) => r.slice(2, 3))).toEqual(["|", "/", "-", "\\", "|"]);
  });

  it("reduced motion draws the same glyph on every tick (the timer text still moves)", async () => {
    const rows = await animate("full", { reducedMotion: true }, 14);
    expect(new Set(rows.map((r) => r.slice(2, 3)))).toEqual(new Set(["•"]));
    expect(rows[0]).toContain("0.0s");
    expect(rows[13]).toContain("1.0s");
  });
});
