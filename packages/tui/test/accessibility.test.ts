import { describe, expect, it } from "vitest";
import type { TerminalCaps } from "../src/caps/types.js";
import { PlainRenderer } from "../src/renderer/adapter-plain.js";
import { createRenderer } from "../src/renderer/index.js";
import type { Frame } from "../src/renderer/interface.js";

function mockCaps(): TerminalCaps {
  return {
    isTTY: true,
    colorDepth: 24,
    kittyKeyboard: true,
    synchronizedOutput: true,
    bracketedPaste: true,
    hyperlinks: true,
    unicode: "full",
    multiplexer: null,
    remote: false,
    terminal: { name: "test-term", source: "TERM" },
    windowsConsole: null,
  };
}

describe("Accessibility & Screen Reader Plain Mode (M6-T07)", () => {
  it("automatically selects PlainRenderer when screenReader: true or RYLOW_SCREEN_READER=1", () => {
    const caps = mockCaps();

    // 1. Explicit screenReader option
    const r1 = createRenderer(caps, { screenReader: true });
    expect(r1).toBeInstanceOf(PlainRenderer);
    expect((r1 as PlainRenderer).screenReader).toBe(true);

    // 2. Env variable
    const oldEnv = process.env.RYLOW_SCREEN_READER;
    try {
      process.env.RYLOW_SCREEN_READER = "1";
      const r2 = createRenderer(caps);
      expect(r2).toBeInstanceOf(PlainRenderer);
      expect((r2 as PlainRenderer).screenReader).toBe(true);
    } finally {
      process.env.RYLOW_SCREEN_READER = oldEnv;
    }
  });

  it("PlainRenderer emits zero cursor movement sequences in screen-reader mode", async () => {
    let output = "";
    const mockStdout = {
      write: (chunk: string) => {
        output += chunk;
        return true;
      },
    };

    const renderer = new PlainRenderer(mockCaps(), {
      stdout: mockStdout as unknown as NodeJS.WritableStream,
      screenReader: true,
    });

    await renderer.start();

    const frame: Frame = {
      committed: [
        [{ text: "Task started: Analyzing codebase structure..." }],
        [{ text: "File edit complete: src/index.ts" }],
      ],
      live: [
        [
          {
            text: "Tool edit_file awaiting approval. Press y to approve, n to reject.",
          },
        ],
      ],
    };

    renderer.render(frame);
    await renderer.stop();

    // Verify accessible content is present
    expect(output).toContain("Task started: Analyzing codebase structure...");
    expect(output).toContain("File edit complete: src/index.ts");
    expect(output).toContain("Tool edit_file awaiting approval. Press y to approve, n to reject.");

    // Assert: output contains ZERO cursor movement or cursor-positioning escapes
    // biome-ignore lint/suspicious/noControlCharactersInRegex: test asserting absence of ANSI escape control chars
    const cursorMoveRegex = /\x1b\[(\d+)?([ABCDEFGHJKSTfgsu])/;
    expect(cursorMoveRegex.test(output)).toBe(false);

    // Assert: output contains zero alternate screen switching
    expect(output).not.toContain("\x1b[?1049h");
    expect(output).not.toContain("\x1b[?25l"); // No cursor hiding
  });

  it("announces live state transitions linearly in screen-reader mode", async () => {
    let output = "";
    const mockStdout = {
      write: (chunk: string) => {
        output += chunk;
        return true;
      },
    };

    const renderer = new PlainRenderer(mockCaps(), {
      stdout: mockStdout as unknown as NodeJS.WritableStream,
      screenReader: true,
    });

    await renderer.start();

    // 1. First live frame: Tool awaiting approval
    renderer.render({
      committed: [],
      live: [[{ text: "Tool shell awaiting approval. Run 'npm test'? (y/n)" }]],
    });

    expect(output).toContain("Tool shell awaiting approval. Run 'npm test'? (y/n)");

    // 2. Second frame with same live text does not duplicate announcement
    const prevLen = output.length;
    renderer.render({
      committed: [],
      live: [[{ text: "Tool shell awaiting approval. Run 'npm test'? (y/n)" }]],
    });
    expect(output.length).toBe(prevLen);

    // 3. Third frame: Live text changes -> announces new state
    renderer.render({
      committed: [[{ text: "Approved shell tool execution." }]],
      live: [[{ text: "Running checks... please wait." }]],
    });

    expect(output).toContain("Running checks... please wait.");

    await renderer.stop();
  });

  it("respects reducedMotion configuration by avoiding animations", () => {
    const renderer = new PlainRenderer(mockCaps(), {
      reducedMotion: true,
    });
    expect(renderer.reducedMotion).toBe(true);
  });
});
