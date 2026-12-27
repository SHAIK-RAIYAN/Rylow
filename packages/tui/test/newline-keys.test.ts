import { describe, expect, it } from "vitest";
import { composerComponent, createComposerState } from "../src/components/composer.js";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { decodeInput, InputDecoder } from "../src/renderer/input.js";
import type { InputEvent } from "../src/renderer/interface.js";
import { ttyCaps } from "./helpers/virtual-term.js";

const one = (s: string) => {
  const events = decodeInput(s);
  expect(events).toHaveLength(1);
  return events[0];
};

describe("newline keys (P05-T07)", () => {
  it("decodes every newline key", () => {
    expect(one("\x1b\r")).toMatchObject({ key: "enter", alt: true, shift: false });
    expect(one("\x1b\n")).toMatchObject({ key: "enter", alt: true });
    expect(one("\n")).toMatchObject({ key: "enter", shift: true });
    expect(one("\x1b[13;2u")).toMatchObject({ key: "enter", shift: true });
    expect(one("\x1b[27;2;13~")).toMatchObject({ key: "enter", shift: true });
    // Plain Enter stays plain, and CRLF is a single Enter.
    expect(one("\r")).toMatchObject({ key: "enter", shift: false, alt: false });
    expect(one("\r\n")).toMatchObject({ key: "enter", shift: false });
  });

  it("a CRLF split across chunks is one plain Enter", () => {
    const d = new InputDecoder();
    const events = [...d.feed("\r"), ...d.feed("\n")];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ key: "enter", shift: false });
  });

  const press = (state: ReturnType<typeof createComposerState>, ev: InputEvent) =>
    composerComponent.handleInput?.(ev, state);

  it("Shift+Enter, Alt+Enter and Ctrl+J insert a newline instead of submitting", () => {
    for (const seq of ["\x1b[13;2u", "\x1b\r", "\n"]) {
      const state = createComposerState();
      state.buffer = "ab";
      state.cursor = 2;
      for (const ev of decodeInput(seq)) expect(press(state, ev)).toBeNull();
      expect(state.buffer).toBe("ab\n");
    }
  });

  it("a trailing backslash plus Enter becomes a newline and does not submit", () => {
    const state = createComposerState();
    state.buffer = "abc\\";
    state.cursor = 4;
    expect(press(state, decodeInput("\r")[0] as InputEvent)).toBeNull();
    expect(state.buffer).toBe("abc\n");
    expect(state.cursor).toBe(4);
    // Plain Enter afterwards submits the whole buffer.
    state.buffer += "def";
    state.cursor = state.buffer.length;
    expect(press(state, decodeInput("\r")[0] as InputEvent)).toBe("abc\ndef");
  });

  it("the renderer enables modifyOtherKeys on every TTY, kitty flags where supported, and restores them", async () => {
    for (const kittyKeyboard of [true, false]) {
      let out = "";
      const stdout = {
        write: (s: string) => {
          out += s;
          return true;
        },
      } as unknown as NodeJS.WritableStream;
      const r = new PiTuiRenderer(ttyCaps({ kittyKeyboard }), { stdout });
      await r.start();
      // modifyOtherKeys keeps Shift+Enter working (Windows Terminal, xterm, ...).
      expect(out).toContain("\x1b[>4;2m");
      expect(out.includes("\x1b[>1u")).toBe(kittyKeyboard);
      await r.stop();
      expect(out).toContain("\x1b[>4;0m");
      expect(out.includes("\x1b[<u")).toBe(kittyKeyboard);
    }
  });
});
