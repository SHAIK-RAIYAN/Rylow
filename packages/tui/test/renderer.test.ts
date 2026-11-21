import { describe, expect, it } from "vitest";
import { createRenderer, PiTuiRenderer, PlainRenderer } from "../src/renderer/index.js";

describe("TUI Renderer Engines (M0-T12)", () => {
  it("createRenderer selects PlainRenderer for non-TTY or plain mode", () => {
    const plain = createRenderer(
      {
        isTTY: false,
        colorDepth: 0,
        kittyKeyboard: false,
        synchronizedOutput: false,
        bracketedPaste: false,
        hyperlinks: false,
        unicode: "basic",
        multiplexer: null,
        remote: false,
        terminal: { source: "unknown" },
      },
      { kind: "plain" },
    );
    expect(plain).toBeInstanceOf(PlainRenderer);
  });

  it("createRenderer selects PiTuiRenderer for TTY interactive mode", () => {
    const pitui = createRenderer({
      isTTY: true,
      colorDepth: 24,
      kittyKeyboard: true,
      synchronizedOutput: true,
      bracketedPaste: true,
      hyperlinks: true,
      unicode: "full",
      multiplexer: null,
      remote: false,
      terminal: { source: "TERM_PROGRAM" },
    });
    expect(pitui).toBeInstanceOf(PiTuiRenderer);
  });

  it("PiTuiRenderer writes committed scrollback and updates live region", async () => {
    let written = "";
    const fakeStdout = {
      write: (data: string) => {
        written += data;
        return true;
      },
    };

    const renderer = new PiTuiRenderer(
      {
        isTTY: true,
        colorDepth: 24,
        kittyKeyboard: false,
        synchronizedOutput: false,
        bracketedPaste: false,
        hyperlinks: false,
        unicode: "full",
        multiplexer: null,
        remote: false,
        terminal: { source: "unknown" },
      },
      {
        stdout: fakeStdout as unknown as NodeJS.WritableStream,
      },
    );

    await renderer.start();
    expect(written).toContain("\x1b[?25l"); // hidden cursor

    // Render frame with live region
    renderer.render({
      committed: [],
      live: [[{ text: "Streaming line 1" }]],
    });
    expect(written).toContain("Streaming line 1");

    // Commit line
    renderer.render({
      committed: [[{ text: "Streaming line 1" }]],
      live: [[{ text: "Streaming line 2" }]],
    });
    expect(written).toContain("Streaming line 2");

    await renderer.stop();
    expect(written).toContain("\x1b[?25h"); // restored cursor
  });
});
