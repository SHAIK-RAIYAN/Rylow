import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { decodeInput, InputDecoder, PASTE_MAX_CHARS } from "../src/renderer/input.js";
import type { InputEvent } from "../src/renderer/interface.js";
import { sanitizeNotification } from "../src/renderer/notify.js";
import { ttyCaps } from "./helpers/virtual-term.js";

function fakeStdout(columns: number, rows: number) {
  const events = new EventEmitter();
  let raw = "";
  const out = {
    columns,
    rows,
    isTTY: true,
    write: (s: string) => {
      raw += s;
      return true;
    },
    on: (evt: string, cb: (...args: unknown[]) => void) => {
      events.on(evt, cb);
      return out;
    },
    off: (evt: string, cb: (...args: unknown[]) => void) => {
      events.off(evt, cb);
      return out;
    },
    once: (evt: string, cb: (...args: unknown[]) => void) => {
      events.once(evt, cb);
      return out;
    },
    emit: (evt: string) => events.emit(evt),
  };
  return { out: out as typeof out & NodeJS.WritableStream, raw: () => raw };
}

describe("UX4-TUI-40: garbage kitty / modifyOtherKeys codepoints", () => {
  it("drops a codepoint beyond Unicode or a lone surrogate instead of throwing", () => {
    expect(() => decodeInput("\x1b[99999999u")).not.toThrow();
    expect(decodeInput("\x1b[99999999u")).toEqual([]);
    expect(decodeInput("\x1b[1114112u")).toEqual([]);
    expect(decodeInput("\x1b[55296u")).toEqual([]);
    expect(decodeInput("\x1b[27;1;99999999~")).toEqual([]);
    // Valid input around the garbage still decodes.
    const evs = decodeInput("a\x1b[99999999ub");
    expect(evs.map((e) => (e.type === "key" ? e.text : e.type))).toEqual(["a", "b"]);
    expect(decodeInput("\x1b[1114111u")).toHaveLength(1);
  });
});

describe("UX4-TUI-41: runs of ESC bytes", () => {
  it("a long run of ESCs neither recurses as deep as the run nor becomes one event", () => {
    const d = new InputDecoder();
    const run = "\x1b".repeat(50_000);
    let events: InputEvent[] = [];
    expect(() => {
      events = d.feed(run).concat(d.flush());
    }).not.toThrow();
    expect(events.length).toBe(25_000);
    expect(events.every((e) => e.type === "key" && e.key === "escape" && e.alt)).toBe(true);
  });

  it("ESC ESC ESC is Alt+Esc then Esc; ESC ESC [A stays Alt+Up", () => {
    expect(decodeInput("\x1b\x1b\x1b")).toEqual([
      expect.objectContaining({ key: "escape", alt: true }),
      expect.objectContaining({ key: "escape", alt: false }),
    ]);
    expect(decodeInput("\x1b\x1b[A")).toEqual([expect.objectContaining({ key: "up", alt: true })]);
  });
});

describe("UX4-TUI-42: oversized paste flush keeps a split end marker", () => {
  it("finds the end marker when its first half closes the chunk that triggers the flush", () => {
    const d = new InputDecoder();
    expect(d.feed("\x1b[200~")).toEqual([]);
    const body = "x".repeat(PASTE_MAX_CHARS);
    const first = d.feed(`${body}\x1b[20`);
    const second = d.feed("1~z");
    const pastes = [...first, ...second].filter((e) => e.type === "paste");
    const text = pastes.map((e) => (e.type === "paste" ? e.text : "")).join("");
    expect(text.length).toBe(body.length);
    expect(text.includes("\x1b")).toBe(false);
    expect(second[second.length - 1]).toMatchObject({ type: "key", key: "char", text: "z" });
    expect(d.flush()).toEqual([]);
  });
});

describe("UX4-TUI-43: notification text is cut on a code point boundary", () => {
  it("never leaves half a surrogate pair before the ellipsis", () => {
    const out = sanitizeNotification(`${"x".repeat(118)}😀${"y".repeat(10)}`);
    expect(out).toBe(`${"x".repeat(118)}…`);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(out)).toBe(false);
    // An emoji that fits whole is kept.
    const kept = sanitizeNotification(`${"x".repeat(117)}😀${"y".repeat(10)}`);
    expect(kept).toBe(`${"x".repeat(117)}😀…`);
  });
});

describe("UX4-TUI-47: a terminal size of 0 is ignored on resize", () => {
  it("keeps a usable width when stdout reports 0 columns", async () => {
    const s = fakeStdout(40, 10);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: s.out, cols: 40, rows: 10 });
    await r.start({ mode: "inline" });
    s.out.columns = 0;
    s.out.rows = 0;
    s.out.emit("resize");
    expect(r.size.cols).toBeGreaterThan(0);
    expect(r.size.rows).toBeGreaterThan(0);
    await r.stop();
  });
});

describe("UX4-TUI-48: OSC 11 terminal background is restored in inline mode", () => {
  it("sends OSC 111 on exit after setting the background inline", async () => {
    const s = fakeStdout(40, 10);
    const r = new PiTuiRenderer(ttyCaps({ colorDepth: 24 }), {
      stdout: s.out,
      cols: 40,
      rows: 10,
      theme: "nord",
      terminalBackground: true,
    });
    await r.start({ mode: "inline" });
    expect(s.raw()).toContain("\x1b]11;#2e3440\x1b\\");
    await r.stop("exit");
    expect(s.raw()).toContain("\x1b]111\x1b\\");
  });
});
