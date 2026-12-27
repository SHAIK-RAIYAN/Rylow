import { describe, expect, it } from "vitest";
import { composerBoxWidthFor } from "../src/components/utils.js";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { InputDecoder } from "../src/renderer/input.js";
import type { Line } from "../src/renderer/interface.js";
import { createVirtualTerm, ttyCaps } from "./helpers/virtual-term.js";

describe("PiTuiRenderer fullscreen mode", () => {
  it("enters alternate screen, never duplicates chat on spinner ticks or resize, and restores on stop", async () => {
    const vt = createVirtualTerm(80, 14);
    let raw = "";
    const write = vt.out.write.bind(vt.out);
    vt.out.write = ((chunk: string) => {
      raw += chunk;
      return write(chunk);
    }) as typeof vt.out.write;

    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 80, rows: 14 });
    await r.start({ mode: "fullscreen" });
    expect(raw).toContain("\x1b[?1049h");

    const committed: Line[] = [
      [{ text: "● rylow  v0.1.0-alpha.2  ·  ~/proj  ·  main" }],
      [],
      [{ text: "› hi" }],
      [],
      [{ text: "  Hello! How can I help?" }],
    ];

    // Simulate multiple spinner ticks while thinking
    for (const glyph of ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴"]) {
      r.render({
        committed,
        live: [
          [{ text: `  ${glyph} Thinking…  1s  · esc to interrupt` }],
          [{ text: "╭────────────────────────────────────╮" }],
          [{ text: "│ › Enter to queue                   │" }],
          [{ text: "╰────────────────────────────────────╯" }],
          [{ text: "" }],
          [{ text: " gemini-3.8-flash · high  ask" }],
        ],
        cursor: { row: 2, col: 4 },
      });
    }

    // Simulate resize
    vt.resize(60, 14);
    await new Promise((res) => setTimeout(res, 60));
    r.render({
      committed,
      live: [
        [{ text: "  ⠦ Thinking…  2s  · esc to interrupt" }],
        [{ text: "╭──────────────────────────╮" }],
        [{ text: "│ › Enter to queue         │" }],
        [{ text: "╰──────────────────────────╯" }],
        [{ text: "" }],
        [{ text: " gemini-3.8-flash · high" }],
      ],
      cursor: { row: 2, col: 4 },
    });

    await vt.flush();
    const screen = vt.screen();
    // Header and user prompt appear exactly once on screen
    expect(screen.filter((l) => l.includes("● rylow"))).toHaveLength(1);
    expect(screen.filter((l) => l.includes("› hi"))).toHaveLength(1);
    // Pinned bottom composer and status line are at the bottom
    expect(screen[13]).toContain("gemini-3.8-flash");
    expect(screen[11]).toContain("╰");

    raw = "";
    await r.stop("exit");
    expect(raw).toContain("\x1b[?1049l");
  });

  it("scrolls chat viewport with scrollOffset while keeping composer pinned", async () => {
    const vt = createVirtualTerm(60, 10);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 60, rows: 10 });
    await r.start({ mode: "fullscreen" });

    const committed: Line[] = Array.from({ length: 20 }, (_, i) => [{ text: `message-${i + 1}` }]);
    const live: Line[] = [
      [{ text: "╭──────────────────────╮" }],
      [{ text: "│ ›                    │" }],
      [{ text: "╰──────────────────────╯" }],
      [{ text: " status" }],
    ];

    // At bottom (scrollOffset = 0): shows last 6 chat lines (15..20)
    r.render({ committed, live, cursor: { row: 1, col: 4 }, scrollOffset: 0 });
    await vt.flush();
    let screen = vt.screen();
    expect(screen[0]).toBe("message-15");
    expect(screen[5]).toBe("message-20");
    expect(screen[9]).toBe(" status");

    // Scrolled up by 5 lines: shows earlier messages and scroll indicator
    r.render({ committed, live, cursor: { row: 1, col: 4 }, scrollOffset: 5 });
    await vt.flush();
    screen = vt.screen();
    expect(screen[0]).toBe("message-10");
    expect(screen[5]).toContain("↓ End to jump to latest");
    expect(screen[9]).toBe(" status");

    // New rows arrive while scrolled up: the view stays on message-10 and the hint counts them.
    committed.push([{ text: "message-21" }], [{ text: "message-22" }], [{ text: "message-23" }]);
    r.render({ committed, live, cursor: { row: 1, col: 4 }, scrollOffset: r.getScrollOffset() });
    await vt.flush();
    screen = vt.screen();
    expect(screen[0]).toBe("message-10");
    expect(screen[5]).toContain("↓ 3 new lines · End to jump to latest");

    await r.stop("exit");
  });

  it("composerBoxWidthFor uses full available width without a 100-col cap", () => {
    expect(composerBoxWidthFor(160)).toBe(159);
    expect(composerBoxWidthFor(120)).toBe(119);
    expect(composerBoxWidthFor(80)).toBe(79);
  });

  it("InputDecoder decodes SGR mouse wheel events for chat scrolling", () => {
    const decoder = new InputDecoder();
    expect(decoder.feed("\x1b[<64;12;8M")).toEqual([
      { type: "mouse", x: 12, y: 8, button: 64, action: "wheel" },
    ]);
    expect(decoder.feed("\x1b[<65;12;8M")).toEqual([
      { type: "mouse", x: 12, y: 8, button: 65, action: "wheel" },
    ]);
  });
});
