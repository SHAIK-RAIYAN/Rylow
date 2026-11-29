import { describe, expect, it } from "vitest";
import { composerComponent, createComposerState } from "../src/components/index.js";
import { decodeInput } from "../src/renderer/input.js";

describe("Newline and Shift+Enter Keys (P05-T07)", () => {
  describe("Decoder mappings", () => {
    it("decodes \\x1b\\r and \\x1b\\n as enter with alt", () => {
      const altEnter1 = decodeInput("\x1b\r");
      expect(altEnter1).toEqual([
        {
          type: "key",
          key: "enter",
          ctrl: false,
          alt: true,
          shift: false,
          meta: false,
          kind: "press",
          text: "\n",
        },
      ]);

      const altEnter2 = decodeInput("\x1b\n");
      expect(altEnter2).toEqual([
        {
          type: "key",
          key: "enter",
          ctrl: false,
          alt: true,
          shift: false,
          meta: false,
          kind: "press",
          text: "\n",
        },
      ]);
    });

    it("decodes lone \\n as enter with shift (Ctrl+J, Ctrl+Enter in WT)", () => {
      const loneLf = decodeInput("\n");
      expect(loneLf).toEqual([
        {
          type: "key",
          key: "enter",
          ctrl: false,
          alt: false,
          shift: true,
          meta: false,
          kind: "press",
          text: "\n",
        },
      ]);
    });

    it("decodes \\x1b[13;2u and \\x1b[27;2;13~ as enter with shift", () => {
      const kittyShiftEnter = decodeInput("\x1b[13;2u");
      expect(kittyShiftEnter).toMatchObject([
        {
          type: "key",
          key: "enter",
          shift: true,
        },
      ]);

      const xtermShiftEnter = decodeInput("\x1b[27;2;13~");
      expect(xtermShiftEnter).toMatchObject([
        {
          type: "key",
          key: "enter",
          shift: true,
        },
      ]);
    });
  });

  describe("Composer newline handling", () => {
    it("inserts newline on Shift+Enter and does not submit", () => {
      const state = createComposerState();
      state.buffer = "hello";
      state.cursor = 5;

      const res = composerComponent.handleInput?.(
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

      expect(res).toBeNull();
      expect(state.buffer).toBe("hello\n");
      expect(state.cursor).toBe(6);
    });

    it("inserts newline on Alt+Enter and does not submit", () => {
      const state = createComposerState();
      state.buffer = "line1";
      state.cursor = 5;

      const res = composerComponent.handleInput?.(
        {
          type: "key",
          key: "enter",
          ctrl: false,
          alt: true,
          shift: false,
          meta: false,
          kind: "press",
        },
        state,
      );

      expect(res).toBeNull();
      expect(state.buffer).toBe("line1\n");
      expect(state.cursor).toBe(6);
    });

    it("replaces trailing backslash with newline on plain Enter and does not submit", () => {
      const state = createComposerState();
      state.buffer = "abc\\";
      state.cursor = 4;

      const res = composerComponent.handleInput?.(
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

      expect(res).toBeNull();
      expect(state.buffer).toBe("abc\n");
      expect(state.cursor).toBe(4);
    });

    it("submits buffer on plain Enter without trailing backslash", () => {
      const state = createComposerState();
      state.buffer = "abc";
      state.cursor = 3;

      const res = composerComponent.handleInput?.(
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

      expect(res).toBe("abc");
      expect(state.buffer).toBe("");
    });
  });
});
