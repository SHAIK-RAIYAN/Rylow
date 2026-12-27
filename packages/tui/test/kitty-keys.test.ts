import { describe, expect, it } from "vitest";
import {
  composerComponent,
  createComposerState,
  getComposerCursorPosition,
} from "../src/components/composer.js";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { decodeInput } from "../src/renderer/input.js";
import { ttyCaps } from "./helpers/virtual-term.js";

const ESC = "\x1b";
const csiU = (...p: string[]) => `${ESC}[${p.join(";")}u`;

describe("kitty keyboard reports (flags 1|2|8|16)", () => {
  it("decodes press, repeat and release of Space", () => {
    const [press] = decodeInput(csiU("32", "1:1", "32"));
    const [rep] = decodeInput(csiU("32", "1:2", "32"));
    const [rel] = decodeInput(csiU("32", "1:3"));
    for (const [ev, kind] of [
      [press, "press"],
      [rep, "repeat"],
      [rel, "release"],
    ] as const) {
      expect(ev).toMatchObject({ type: "key", key: "char", text: " ", kind, kitty: true });
    }
  });

  it("plain legacy text is press without the kitty mark", () => {
    expect(decodeInput(" ")[0]).toMatchObject({ key: "char", text: " ", kind: "press" });
    expect(decodeInput(" ")[0]).not.toHaveProperty("kitty", true);
  });

  it("uses the associated text for letters, shifted letters and symbols", () => {
    expect(decodeInput(csiU("97", "1", "97"))[0]).toMatchObject({ text: "a" });
    expect(decodeInput(csiU("97", "2", "65"))[0]).toMatchObject({ text: "A", shift: true });
    expect(decodeInput(csiU("49", "2", "33"))[0]).toMatchObject({ text: "!" });
    // A layout character the codepoint alone would not give.
    expect(decodeInput(csiU("101", "1", "233"))[0]).toMatchObject({ text: "é" });
  });

  it("without associated text, shift gives the alternate key or the upper-case letter", () => {
    expect(decodeInput(csiU("97", "2"))[0]).toMatchObject({ text: "A" });
    expect(decodeInput(csiU("49:33", "2"))[0]).toMatchObject({ text: "!" });
  });

  it("keeps Enter, Tab, Backspace, Escape and arrows as named keys with their kind", () => {
    expect(decodeInput(csiU("13"))[0]).toMatchObject({ key: "enter", kind: "press" });
    expect(decodeInput(csiU("13", "1:3"))[0]).toMatchObject({ key: "enter", kind: "release" });
    expect(decodeInput(csiU("9"))[0]).toMatchObject({ key: "tab" });
    expect(decodeInput(csiU("127"))[0]).toMatchObject({ key: "backspace" });
    expect(decodeInput(csiU("27"))[0]).toMatchObject({ key: "escape" });
    expect(decodeInput(csiU("57352"))[0]).toMatchObject({ key: "up" });
  });

  it("decodes Ctrl+Space, Ctrl+letters and Alt+letters", () => {
    expect(decodeInput(csiU("32", "5"))[0]).toMatchObject({ text: " ", ctrl: true });
    expect(decodeInput(csiU("99", "5"))[0]).toMatchObject({ text: "c", ctrl: true });
    expect(decodeInput(csiU("122", "5"))[0]).toMatchObject({ text: "z", ctrl: true });
    expect(decodeInput(csiU("118", "3"))[0]).toMatchObject({ text: "v", alt: true });
    // Legacy NUL is Ctrl+Space too.
    expect(decodeInput("\x00")[0]).toMatchObject({ text: " ", ctrl: true });
  });

  it("drops lone modifier and lock key reports instead of typing them", () => {
    expect(decodeInput(csiU("57441", "2"))).toEqual([]);
    expect(decodeInput(csiU("57358"))[0]).toMatchObject({ key: "pageup" });
  });

  it("types a whole sentence from flag-8 reports into the composer", () => {
    const state = createComposerState();
    const stream = [
      csiU("72", "2", "72"), // H
      csiU("101", "1", "101"),
      csiU("108", "1", "108"),
      csiU("108", "1", "108"),
      csiU("111", "1", "111"),
      csiU("32", "1", "32"),
      csiU("119", "1", "119"),
      csiU("111", "1:2", "111"), // auto-repeat of the same key
      csiU("33", "1", "33"),
      csiU("111", "1:3"), // release: must not type
      csiU("32", "1:3"),
      csiU("127"), // backspace removes "!"
      csiU("127", "1:3"),
    ].join("");
    for (const ev of decodeInput(stream)) composerComponent.handleInput?.(ev, state);
    expect(state.buffer).toBe("Hello wo");
  });
});

describe("composer ghost text", () => {
  it("draws the ghost at the cursor in gray and keeps it out of the buffer", () => {
    const state = createComposerState();
    state.buffer = "fix the ";
    state.cursor = 8;
    state.ghost = "login bug";
    const rows = composerComponent.render(state, { width: 60, caps: { unicode: "full" } } as never);
    const line = rows[1] ?? [];
    expect(line.map((s) => s.text).join("")).toContain("fix the login bug");
    expect(line.find((s) => s.text === "login bug")?.style).toBe("text.subtle");
    expect(state.buffer).toBe("fix the ");
    const pos = getComposerCursorPosition(state, { width: 60 } as never);
    expect(pos?.col).toBe(2 + 2 + "fix the login bug".length);
  });

  it("shows the ghost over the placeholder on an empty buffer and in the middle of text", () => {
    const state = createComposerState();
    state.ghost = "hello";
    const rows = composerComponent.render(state, { width: 60, caps: { unicode: "full" } } as never);
    expect((rows[1] ?? []).map((s) => s.text).join("")).toContain("> hello");
    state.buffer = "ab cd";
    state.cursor = 2;
    state.ghost = " X";
    const mid = composerComponent.render(state, { width: 60, caps: { unicode: "full" } } as never);
    expect((mid[1] ?? []).map((s) => s.text).join("")).toContain("ab X cd");
  });
});

describe("renderer key reports (setKeyReports)", () => {
  const capture = () => {
    let out = "";
    const stdout = {
      write: (s: string) => {
        out += s;
        return true;
      },
    } as unknown as NodeJS.WritableStream;
    return { stdout, get: () => out, clear: () => (out = "") };
  };

  it("pushes flags 1|2|8|16 on request and pops them again, leaving the base flags alone", async () => {
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps({ kittyKeyboard: true }), { stdout: c.stdout });
    await r.start({ mode: "fullscreen" });
    expect(c.get()).toContain(`${ESC}[>1u`);
    expect(c.get()).not.toContain(`${ESC}[>27u`);
    c.clear();
    expect(r.setKeyReports(true)).toBe(true);
    expect(c.get()).toBe(`${ESC}[>27u`);
    c.clear();
    expect(r.setKeyReports(true)).toBe(true);
    expect(c.get()).toBe("");
    expect(r.setKeyReports(false)).toBe(true);
    expect(c.get()).toBe(`${ESC}[<u`);
    c.clear();
    r.setKeyReports(false);
    expect(c.get()).toBe("");
    await r.stop();
  });

  it("pops the extra entry on exit, and again pushes it when the terminal is re-entered", async () => {
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps({ kittyKeyboard: true }), { stdout: c.stdout });
    await r.start({ mode: "fullscreen" });
    r.setKeyReports(true);
    c.clear();
    await r.stop("suspend");
    // Two pops: the report flags and the base flags.
    expect(c.get().split(`${ESC}[<u`).length - 1).toBe(2);
    c.clear();
    await r.start({ mode: "fullscreen" });
    expect(c.get()).toContain(`${ESC}[>1u`);
    expect(c.get()).toContain(`${ESC}[>27u`);
    c.clear();
    await r.stop();
    expect(c.get().split(`${ESC}[<u`).length - 1).toBe(2);
  });

  it("says no where the terminal has no kitty keyboard support or is GNU screen", async () => {
    const c = capture();
    const plain = new PiTuiRenderer(ttyCaps({ kittyKeyboard: false }), { stdout: c.stdout });
    await plain.start({ mode: "fullscreen" });
    expect(plain.setKeyReports(true)).toBe(false);
    expect(c.get()).not.toContain(`${ESC}[>27u`);
    await plain.stop();
    const d = capture();
    const screen = new PiTuiRenderer(ttyCaps({ kittyKeyboard: true, multiplexer: "screen" }), {
      stdout: d.stdout,
    });
    await screen.start({ mode: "fullscreen" });
    expect(screen.setKeyReports(true)).toBe(false);
    await screen.stop();
  });
});

describe("kitty event types on non-CSI-u keys", () => {
  it("arrow, Home, Delete and Page keys report repeat and release with the right modifiers", () => {
    expect(decodeInput(`${ESC}[1;1:3A`)[0]).toMatchObject({
      key: "up",
      kind: "release",
      kitty: true,
    });
    expect(decodeInput(`${ESC}[1;5:2C`)[0]).toMatchObject({
      key: "right",
      kind: "repeat",
      ctrl: true,
    });
    expect(decodeInput(`${ESC}[1;1:3H`)[0]).toMatchObject({ key: "home", kind: "release" });
    expect(decodeInput(`${ESC}[3;1:3~`)[0]).toMatchObject({ key: "delete", kind: "release" });
    expect(decodeInput(`${ESC}[5;2:2~`)[0]).toMatchObject({
      key: "pageup",
      kind: "repeat",
      shift: true,
    });
  });

  it("legacy sequences are unchanged: a plain press without the kitty mark", () => {
    const up = decodeInput(`${ESC}[A`)[0];
    expect(up).toMatchObject({ key: "up", kind: "press" });
    expect(up).not.toHaveProperty("kitty");
    expect(decodeInput(`${ESC}[1;5A`)[0]).toMatchObject({ key: "up", kind: "press", ctrl: true });
  });

  it("the composer ignores a release of an arrow instead of moving twice", () => {
    const state = createComposerState();
    state.buffer = "abc";
    state.cursor = 3;
    const stream = `${ESC}[1;1A${ESC}[1;1:3A${ESC}[1;1D${ESC}[1;1:3D`;
    for (const ev of decodeInput(stream)) composerComponent.handleInput?.(ev, state);
    expect(state.cursor).toBe(2);
  });
});
