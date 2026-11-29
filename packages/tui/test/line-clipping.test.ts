import { describe, expect, it } from "vitest";
import { truncateLine, sanitizeSpanText, prepareLiveLines } from "../src/components/utils.js";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { createVirtualTerm } from "./helpers/virtual-term.js";

describe("P05-T02: Live line clipping & sanitization", () => {
  it("truncates lines to maxWidth - 1 with ellipsis", () => {
    const line = [{ text: "0123456789abcdefghij" }]; // 20 chars
    const truncated = truncateLine(line, 10);
    const text = truncated.map((s) => s.text).join("");
    expect(text.length).toBe(10);
    expect(text).toBe("012345678…");
  });

  it("sanitizes tabs to 4 spaces and strips control characters", () => {
    const sanitized = sanitizeSpanText("hello\tworld\x07\x00\x1b[31mred\x1b[0m");
    expect(sanitized).toContain("hello    world");
    expect(sanitized).not.toContain("\x07");
    expect(sanitized).not.toContain("\x00");
  });

  it("at 40 columns, renders a 200-character live line without line wrapping or leftover rows", async () => {
    const { out, flush, screen } = createVirtualTerm(40, 24);
    const renderer = new PiTuiRenderer(
      {
        unicode: "full",
        colorDepth: 24,
        synchronizedOutput: false,
        kittyKeyboard: false,
        bracketedPaste: false,
        hyperlinks: false,
      },
      { stdout: out, cols: 40, rows: 24 },
    );

    renderer.start();

    // Render a 200-char live line
    const longString = "A".repeat(200);
    renderer.render({
      committed: [],
      live: [[{ text: longString }]],
      cursor: null,
    });
    await flush();

    let lines = screen().filter((l) => l.trim().length > 0);
    // Should take exactly 1 physical row on screen, not wrap across 5 rows
    expect(lines.length).toBe(1);
    expect(lines[0]!.length).toBeLessThanOrEqual(40);
    expect(lines[0]).toContain("…");

    // Then render a 1-line frame
    renderer.render({
      committed: [],
      live: [[{ text: "Short live line" }]],
      cursor: null,
    });
    await flush();

    lines = screen().filter((l) => l.trim().length > 0);
    expect(lines.length).toBe(1);
    expect(lines[0]).toBe("Short live line");

    renderer.stop();
  });
});
