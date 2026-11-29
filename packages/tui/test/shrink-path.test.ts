import { describe, expect, it } from "vitest";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { createVirtualTerm } from "./helpers/virtual-term.js";

describe("P05-T01: Live region shrink path", () => {
  it("clears shrunk rows without moving cursor into scrollback", async () => {
    const { out, flush, screen } = createVirtualTerm(80, 24);
    const renderer = new PiTuiRenderer(
      {
        unicode: "full",
        colorDepth: 24,
        synchronizedOutput: false,
        kittyKeyboard: false,
        bracketedPaste: false,
        hyperlinks: false,
      },
      { stdout: out },
    );

    renderer.start();

    // 1. Commit "HEADER"
    renderer.render({
      committed: [[{ text: "HEADER" }]],
      live: [],
    });
    await flush();

    // Repeat 5 times: 9 live lines, then 3 live lines with cursor on row 1
    for (let cycle = 0; cycle < 5; cycle++) {
      renderer.render({
        committed: [[{ text: "HEADER" }]],
        live: Array.from({ length: 9 }, (_, i) => [{ text: `Live line ${i}` }]),
        cursor: { row: 8, col: 0 },
      });
      await flush();

      renderer.render({
        committed: [[{ text: "HEADER" }]],
        live: [
          [{ text: "Short line 0" }],
          [{ text: "Short line 1" }],
          [{ text: "Short line 2" }],
        ],
        cursor: { row: 1, col: 5 },
      });
      await flush();

      const lines = screen().filter((l) => l.trim().length > 0);
      expect(lines[0]).toBe("HEADER");
      expect(lines[1]).toBe("Short line 0");
      expect(lines[2]).toBe("Short line 1");
      expect(lines[3]).toBe("Short line 2");
      expect(lines.length).toBe(4);
    }

    renderer.stop();
  });
});
