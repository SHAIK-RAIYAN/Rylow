import { describe, expect, it } from "vitest";
import {
  composerComponent,
  createComposerState,
  getComposerCursorPosition,
  getNextGraphemeOffset,
  getPreviousGraphemeOffset,
  lineWidth,
  splitIntoVisualLines,
  stringWidth,
} from "../src/components/index.js";
import type { RenderCtx } from "../src/components/types.js";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { decodeInput } from "../src/renderer/input.js";
import { getTheme } from "../src/theme/themes/index.js";

function makeCtx(width = 80, unicode: "full" | "ascii" = "full"): RenderCtx {
  return {
    width,
    theme: getTheme("rylow-dark"),
    caps: {
      colorDepth: 24,
      unicode,
      kittyKeyboard: true,
      synchronizedOutput: true,
      bracketedPaste: true,
      hyperlinks: true,
    },
  };
}

describe("Composer & TUI Reliability (Prompt 3)", () => {
  describe("Priority 1: Visible Border & Frame Width Invariant", () => {
    it("ensures every row has exact boxWidth columns at width 80", () => {
      const state = createComposerState();
      state.buffer = "Hello world";
      state.cursor = 5;

      const lines = composerComponent.render(state, makeCtx(80));
      expect(lines.length).toBeGreaterThanOrEqual(3); // top border, content, bottom border

      for (const line of lines) {
        expect(lineWidth(line)).toBe(79); // last terminal column stays free (P05-T10)
      }
    });

    it("ensures every row has exact boxWidth columns at narrow width 40", () => {
      const state = createComposerState();
      state.buffer = "Narrow terminal test prompt";
      state.cursor = 10;

      const lines = composerComponent.render(state, makeCtx(40));
      for (const line of lines) {
        expect(lineWidth(line)).toBe(39); // last terminal column stays free (P05-T10)
      }
    });

    it("ensures every row has exact boxWidth columns at wide width 120", () => {
      const state = createComposerState();
      state.buffer = "Wide terminal test prompt";
      state.cursor = 5;

      // Box width is capped at 100 per spec
      const lines = composerComponent.render(state, makeCtx(120));
      for (const line of lines) {
        expect(lineWidth(line)).toBe(100);
      }
    });

    it("renders ASCII borders cleanly when unicode='ascii'", () => {
      const state = createComposerState();
      state.buffer = "ASCII mode test";
      const lines = composerComponent.render(state, makeCtx(80, "ascii"));

      const renderedText = lines.map((l) => l.map((s) => s.text).join("")).join("\n");
      expect(renderedText).toContain("+");
      expect(renderedText).toContain("-");
      expect(renderedText).toContain("|");
      expect(renderedText).not.toContain("╭");
      expect(renderedText).not.toContain("│");

      for (const line of lines) {
        expect(lineWidth(line)).toBe(79); // last terminal column stays free (P05-T10)
      }
    });
  });

  describe("Priority 1: Character Insertion, Deletion & Graphemes", () => {
    it("inserts and deletes regular characters with cursor tracking", () => {
      const state = createComposerState();
      composerComponent.handleInput(
        {
          type: "key",
          key: "char",
          text: "abc",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("abc");
      expect(state.cursor).toBe(3);

      // Backspace
      composerComponent.handleInput(
        {
          type: "key",
          key: "backspace",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("ab");
      expect(state.cursor).toBe(2);

      // Left arrow, then Delete key
      composerComponent.handleInput(
        {
          type: "key",
          key: "left",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.cursor).toBe(1);

      composerComponent.handleInput(
        {
          type: "key",
          key: "delete",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("a");
      expect(state.cursor).toBe(1);
    });

    it("handles Unicode wide characters, CJK and Emojis without splitting surrogates", () => {
      const state = createComposerState();

      // Insert CJK and Emoji
      composerComponent.handleInput(
        {
          type: "key",
          key: "char",
          text: "你好🚀世界",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("你好🚀世界");

      // Verify border alignment with wide characters
      const lines = composerComponent.render(state, makeCtx(80));
      for (const line of lines) {
        expect(lineWidth(line)).toBe(79); // last terminal column stays free (P05-T10)
      }

      // Backspace deletes '界'
      composerComponent.handleInput(
        {
          type: "key",
          key: "backspace",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("你好🚀世");

      // Backspace deletes '世'
      composerComponent.handleInput(
        {
          type: "key",
          key: "backspace",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("你好🚀");

      // Backspace deletes entire emoji '🚀' (2 UTF-16 code units in 1 grapheme)
      composerComponent.handleInput(
        {
          type: "key",
          key: "backspace",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("你好");
    });

    it("handles complex emoji ZWJ sequences correctly", () => {
      const zwjEmoji = "👨‍💻"; // Man technologist: 5 code units
      expect(stringWidth(zwjEmoji)).toBe(2);

      const next = getNextGraphemeOffset(zwjEmoji, 0);
      expect(next).toBe(zwjEmoji.length);

      const prev = getPreviousGraphemeOffset(zwjEmoji, zwjEmoji.length);
      expect(prev).toBe(0);
    });
  });

  describe("Priority 1: Multiline Input & Vertical Navigation", () => {
    it("inserts newline on Shift+Enter and navigates between lines with Up/Down", () => {
      const state = createComposerState();
      state.history = ["prior command"];

      // Type line 1
      composerComponent.handleInput(
        {
          type: "key",
          key: "char",
          text: "first line",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );

      // Shift+Enter inserts newline
      composerComponent.handleInput(
        {
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: true,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("first line\n");

      // Type line 2
      composerComponent.handleInput(
        {
          type: "key",
          key: "char",
          text: "second line",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("first line\nsecond line");

      // Cursor is at end of line 2. Press Up: should move to line 1 at matching column!
      composerComponent.handleInput(
        {
          type: "key",
          key: "up",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );

      // Buffer must remain intact (did not load history!)
      expect(state.buffer).toBe("first line\nsecond line");
      expect(state.cursor).toBeLessThan("first line".length + 1);

      // Press Down: moves back down to line 2
      composerComponent.handleInput(
        {
          type: "key",
          key: "down",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("first line\nsecond line");
      expect(state.cursor).toBeGreaterThanOrEqual("first line\n".length);

      // Enter without shift submits
      const submitted = composerComponent.handleInput(
        {
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(submitted).toBe("first line\nsecond line");
      expect(state.buffer).toBe("");
    });

    it("navigates history when Up is pressed on first line and Down on last line", () => {
      const state = createComposerState();
      state.history = ["cmd1", "cmd2"];

      // Arrow Up on empty composer: loads cmd2
      composerComponent.handleInput(
        {
          type: "key",
          key: "up",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("cmd2");

      // Arrow Up again: loads cmd1
      composerComponent.handleInput(
        {
          type: "key",
          key: "up",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("cmd1");

      // Arrow Down: moves to cmd2
      composerComponent.handleInput(
        {
          type: "key",
          key: "down",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("cmd2");

      // Arrow Down again: clears to empty buffer
      composerComponent.handleInput(
        {
          type: "key",
          key: "down",
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );
      expect(state.buffer).toBe("");
    });
  });

  describe("Priority 1: Long-Line Wrapping & Input Scrolling", () => {
    it("wraps long lines into visual lines without exceeding innerWidth", () => {
      const longText =
        "This is an exceptionally long command line prompt intended to test word wrapping inside the composer bordered box accurately.";
      const visualLines = splitIntoVisualLines(longText, 40, 2, 2);

      expect(visualLines.length).toBeGreaterThan(1);
      for (const vl of visualLines) {
        expect(stringWidth(vl.text)).toBeLessThanOrEqual(40);
      }
    });

    it("scrolls vertically when visual lines exceed maxVisibleLines", () => {
      const state = createComposerState();
      state.maxVisibleLines = 4;
      // 8 lines of text
      state.buffer = "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8";
      state.cursor = state.buffer.length; // cursor at line 8

      const lines = composerComponent.render(state, makeCtx(80));
      // Top border (1) + 4 visible lines + bottom border (1) = 6 lines
      expect(lines.length).toBe(6);

      const renderedText = lines.map((l) => l.map((s) => s.text).join("")).join("\n");
      // Scrolled down, so top border should indicate more above
      expect(renderedText).toContain("▲ more above");
      expect(renderedText).toContain("line 8");

      for (const line of lines) {
        expect(lineWidth(line)).toBe(79); // last terminal column stays free (P05-T10)
      }
    });
  });

  describe("Priority 1: Pasted Text Handling", () => {
    it("normalizes CRLF and inserts pasted text at cursor without submitting", () => {
      const state = createComposerState();
      state.buffer = "start ";
      state.cursor = 6;

      const pasted = "const x = 1;\r\nconst y = 2;\r\nconsole.log(x + y);";
      const result = composerComponent.handleInput({ type: "paste", text: pasted }, state);

      expect(result).toBeNull(); // Did not submit
      expect(state.buffer).toBe("start const x = 1;\nconst y = 2;\nconsole.log(x + y);");
      expect(state.buffer).not.toContain("\r");
    });
  });

  describe("Priority 1 & 2: Hardware Cursor Positioning & PiTuiRenderer", () => {
    it("calculates accurate cursor coordinates inside composer box", () => {
      const state = createComposerState();
      state.buffer = "hello";
      state.cursor = 3;

      const pos = getComposerCursorPosition(state, makeCtx(80));
      expect(pos).not.toBeNull();
      // Row 1 (first row inside box after top border)
      expect(pos?.row).toBe(1);
      // Col 2 (left border '│ ') + 2 (symbol '> ') + 3 ('hel') = 7
      expect(pos?.col).toBe(7);
    });

    it("PiTuiRenderer positions cursor and manages live region without overflow", async () => {
      let output = "";
      const fakeStdout = {
        write: (chunk: string) => {
          output += chunk;
          return true;
        },
      };

      const renderer = new PiTuiRenderer(
        {
          isTTY: true,
          colorDepth: 24,
          kittyKeyboard: true,
          synchronizedOutput: true,
          bracketedPaste: true,
          hyperlinks: true,
          unicode: "full",
          multiplexer: null,
          remote: false,
          terminal: { source: "test" },
        },
        {
          stdout: fakeStdout as unknown as NodeJS.WritableStream,
        },
      );

      await renderer.start();

      // Render frame with cursor at row 1, col 5
      renderer.render({
        committed: [],
        live: [[{ text: "╭──────╮" }], [{ text: "│ > hi │" }], [{ text: "╰──────╯" }]],
        cursor: { row: 1, col: 5 },
      });

      // Cursor should be unhidden and positioned
      expect(output).toContain("\x1b[?25h"); // Cursor made visible
      expect(output).toContain("\x1b[6G"); // Col 5 + 1 = 6G

      // Render frame without cursor (e.g. agent running)
      output = "";
      renderer.render({
        committed: [],
        live: [[{ text: "Streaming agent response..." }], [{ text: "statusline" }]],
        cursor: null,
      });

      // Cursor should be hidden during execution
      expect(output).toContain("\x1b[?25l");

      await renderer.stop();
      expect(output).toContain("\x1b[?25h"); // Restored on stop
    });
  });

  describe("Priority 3: Keyboard Decoding", () => {
    it("decodes Delete key from ANSI sequences", () => {
      const events = decodeInput("\x1b[3~");
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: "key", key: "delete" });
    });

    it("decodes Delete key from Kitty protocol", () => {
      const events = decodeInput("\x1b[57376u");
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: "key", key: "delete" });
    });

    it("decodes Shift+Enter across Kitty, ANSI, and modifyOtherKeys", () => {
      // Kitty: \x1b[13;2u
      const kittyEvents = decodeInput("\x1b[13;2u");
      expect(kittyEvents).toHaveLength(1);
      expect(kittyEvents[0]).toMatchObject({ type: "key", key: "enter", shift: true });

      // modifyOtherKeys: \x1b[27;2;13~
      const xtermEvents = decodeInput("\x1b[27;2;13~");
      expect(xtermEvents).toHaveLength(1);
      expect(xtermEvents[0]).toMatchObject({ type: "key", key: "enter", shift: true });

      // ANSI alternative: \x1b[13;2~
      const altEvents = decodeInput("\x1b[13;2~");
      expect(altEvents).toHaveLength(1);
      expect(altEvents[0]).toMatchObject({ type: "key", key: "enter", shift: true });
    });

    it("decodes Arrow keys, Home, End, Tab, Backspace, Ctrl+C, Ctrl+D", () => {
      expect(decodeInput("\x1b[A")[0]).toMatchObject({ type: "key", key: "up" });
      expect(decodeInput("\x1b[B")[0]).toMatchObject({ type: "key", key: "down" });
      expect(decodeInput("\x1b[C")[0]).toMatchObject({ type: "key", key: "right" });
      expect(decodeInput("\x1b[D")[0]).toMatchObject({ type: "key", key: "left" });
      expect(decodeInput("\x1b[H")[0]).toMatchObject({ type: "key", key: "home" });
      expect(decodeInput("\x1b[F")[0]).toMatchObject({ type: "key", key: "end" });
      expect(decodeInput("\t")[0]).toMatchObject({ type: "key", key: "tab" });
      expect(decodeInput("\x7f")[0]).toMatchObject({ type: "key", key: "backspace" });
      expect(decodeInput("\x03")[0]).toMatchObject({
        type: "key",
        key: "char",
        ctrl: true,
        text: "c",
      });
      expect(decodeInput("\x04")[0]).toMatchObject({
        type: "key",
        key: "char",
        ctrl: true,
        text: "d",
      });
    });
  });
});
