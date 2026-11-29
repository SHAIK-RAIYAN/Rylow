import { describe, expect, it } from "vitest";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { PlainRenderer } from "../src/renderer/adapter-plain.js";
import { createVirtualTerm } from "./helpers/virtual-term.js";

describe("P05-T04: Resize without ghosts", () => {
  it("draws a 100-column frame, then resizes to 60x24, then renders cleanly", async () => {
    const { term, out, flush, screen, resize } = createVirtualTerm(100, 24);
    const renderer = new PiTuiRenderer(
      {
        unicode: "full",
        colorDepth: 24,
        synchronizedOutput: false,
        kittyKeyboard: false,
        bracketedPaste: false,
        hyperlinks: false,
      },
      { stdout: out, cols: 100, rows: 24 },
    );
    renderer.start();

    // Render a composer-like frame at 100 columns
    renderer.render({
      committed: [],
      live: [
        [{ text: "┌" + "─".repeat(90) + "┐" }],
        [{ text: "│" + " ".repeat(90) + "│" }],
        [{ text: "└" + "─".repeat(90) + "┘" }],
      ],
      cursor: { row: 1, col: 2 },
    });
    await flush();

    // Resize to 60 cols
    resize(60, 24);
    // Wait for 40ms to trigger debounced resize handler
    await new Promise((r) => setTimeout(r, 40));

    // Render new frame at 60 cols
    renderer.render({
      committed: [],
      live: [
        [{ text: "┌" + "─".repeat(50) + "┐" }],
        [{ text: "│" + " ".repeat(50) + "│" }],
        [{ text: "└" + "─".repeat(50) + "┘" }],
      ],
      cursor: { row: 1, col: 2 },
    });
    await flush();

    const lines = screen().filter((l) => l.trim().length > 0);
    // Exactly 3 lines (one box), no leftover ghost lines from 100 cols
    expect(lines.length).toBe(3);
    expect(lines[0]!.trim()).toBe("┌" + "─".repeat(50) + "┐");
    expect(lines[2]!.trim()).toBe("└" + "─".repeat(50) + "┘");

    renderer.stop();
  });
});

describe("P05-T05: Committed-array resets", () => {
  it("re-renders newly committed line when committed array is reset to a shorter length", async () => {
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
      { stdout: out, cols: 80, rows: 24 },
    );
    renderer.start();

    // 1. Commit 10 lines
    renderer.render({
      committed: Array.from({ length: 10 }, (_, i) => [{ text: `Line ${i}` }]),
      live: [],
    });
    await flush();

    // 2. Send frame with reset committed: ["x"]
    renderer.render({
      committed: [[{ text: "x" }]],
      live: [],
    });
    await flush();

    const lines = screen().filter((l) => l.trim().length > 0);
    expect(lines).toContain("x");

    renderer.stop();
  });

  it("PlainRenderer handles committed array reset cleanly", () => {
    let output = "";
    const stdout = {
      write: (chunk: string) => {
        output += chunk;
        return true;
      },
    } as unknown as NodeJS.WritableStream;

    const renderer = new PlainRenderer(
      {
        unicode: "ascii",
        colorDepth: 0,
        synchronizedOutput: false,
        kittyKeyboard: false,
        bracketedPaste: false,
        hyperlinks: false,
      },
      { stdout },
    );
    renderer.start();

    // Commit 10 lines
    renderer.render({
      committed: Array.from({ length: 10 }, (_, i) => [{ text: `Initial ${i}` }]),
      live: [],
    });
    expect(output).toContain("Initial 9");

    // Reset committed
    renderer.render({
      committed: [[{ text: "restarted session" }]],
      live: [],
    });
    expect(output).toContain("restarted session");

    renderer.stop();
  });
});
