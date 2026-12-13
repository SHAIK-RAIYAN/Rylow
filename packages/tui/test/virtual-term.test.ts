import { describe, expect, it } from "vitest";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { createVirtualTerm, ttyCaps } from "./helpers/virtual-term.js";

describe("virtual terminal harness (P05-T00)", () => {
  it("shows committed and live lines the way a terminal would", async () => {
    const vt = createVirtualTerm(40, 10);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 40, rows: 10 });
    await r.start();
    r.render({
      committed: [[{ text: "HEADER" }]],
      live: [[{ text: "live 1" }], [{ text: "live 2" }]],
    });
    await vt.flush();
    expect(vt.content()).toEqual(["HEADER", "live 1", "live 2"]);
    await r.stop();
  });
});
