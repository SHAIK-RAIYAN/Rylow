import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  decodeInput,
  InputDecoder,
  PASTE_MAX_CHARS,
  PASTE_TIMEOUT_MS,
} from "../src/renderer/input.js";
import type { InputEvent } from "../src/renderer/interface.js";

const keys = (events: InputEvent[]) =>
  events.map((e) => (e.type === "key" ? (e.text ?? e.key) : e.type));

describe("InputDecoder pending state (TUI-RENDERER-01)", () => {
  it("a sequence split across chunks decodes once and does not eat the next key", () => {
    const d = new InputDecoder();
    expect(d.feed("\x1b[")).toEqual([]);
    const up = d.feed("A");
    expect(up).toHaveLength(1);
    expect(up[0]).toMatchObject({ key: "up" });
    // The stale "ESC [" prefix must not swallow "x" as a CSI final byte.
    const x = d.feed("x");
    expect(x).toHaveLength(1);
    expect(x[0]).toMatchObject({ key: "char", text: "x" });
    expect(d.flush()).toEqual([]);
  });

  it("the escape timer does not emit a phantom Alt+[ after a split sequence completed", () => {
    vi.useFakeTimers();
    try {
      const released: InputEvent[][] = [];
      const d = new InputDecoder({ onTimeout: (e) => released.push(e) });
      d.feed("\x1b[");
      d.feed("A");
      vi.advanceTimersByTime(500);
      expect(released).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("terminal replies are not typing (TUI-RENDERER-09)", () => {
  it("consumes OSC 11, DA1, kitty and DECRQM replies without producing text", () => {
    const reply =
      "\x1b]11;rgb:1e1e/1e1e/1e1e\x07\x1b[?1;2c\x1b[?0u\x1b[?2026;2$y\x1b]11;rgb:00/00/00\x1b\\";
    expect(decodeInput(reply)).toEqual([]);
  });

  it("consumes a reply split across chunks and keeps later typing", () => {
    const d = new InputDecoder();
    expect(d.feed("\x1b]11;rgb:1e1e/1e")).toEqual([]);
    expect(d.feed("1e/1e1e\x07a")).toHaveLength(1);
    expect(d.flush()).toEqual([]);
  });

  it("consumes a DCS reply", () => {
    expect(keys(decodeInput("\x1bP>|WezTerm 2025\x1b\\z"))).toEqual(["z"]);
  });

  it("a bare Alt+P still arrives as Alt+P after the escape timeout", () => {
    const events = decodeInput("\x1bP");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ key: "char", text: "P", alt: true });
  });
});

describe("unbracketed paste heuristic (TUI-RENDERER-12)", () => {
  it("a multi-chunk paste is never partly submitted", () => {
    let t = 1000;
    const d = new InputDecoder({ now: () => t });
    const first = d.feed("line one\rline two\r");
    expect(first).toEqual([{ type: "paste", text: "line one\rline two\r" }]);
    t += 3;
    // The last chunk of the same paste ends in a CR: that is not an Enter.
    const second = d.feed("line three\r");
    expect(second).toEqual([{ type: "paste", text: "line three\r" }]);
  });

  it("typing after the paste window is normal input again", () => {
    let t = 1000;
    const d = new InputDecoder({ now: () => t });
    d.feed("a\rb\r");
    t += 500;
    const events = d.feed("\r");
    expect(events[0]).toMatchObject({ key: "enter" });
  });

  it("is off once the terminal has sent a bracketed paste", () => {
    const d = new InputDecoder();
    d.feed("\x1b[200~x\x1b[201~");
    const events = d.feed("ab\rcd\r");
    expect(events.some((e) => e.type === "paste")).toBe(false);
    expect(events.filter((e) => e.type === "key" && e.key === "enter")).toHaveLength(2);
  });
});

describe("bracketed paste robustness (TUI-RENDERER-13/14)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("flushes a paste with no end marker after a timeout and resumes normal decoding", () => {
    const released: InputEvent[][] = [];
    const d = new InputDecoder({ onTimeout: (e) => released.push(e) });
    expect(d.feed("\x1b[200~half a paste")).toEqual([]);
    vi.advanceTimersByTime(PASTE_TIMEOUT_MS + 10);
    expect(released).toEqual([[{ type: "paste", text: "half a paste" }]]);
    // Ctrl+C works again.
    expect(d.feed("\x03")[0]).toMatchObject({ key: "char", text: "c", ctrl: true });
  });

  it("a very large paste is flushed in pieces instead of growing without bound", () => {
    const d = new InputDecoder();
    d.feed("\x1b[200~");
    const chunk = "x".repeat(1024 * 1024);
    const events: InputEvent[] = [];
    for (let i = 0; i <= PASTE_MAX_CHARS / chunk.length; i++) events.push(...d.feed(chunk));
    expect(events.some((e) => e.type === "paste")).toBe(true);
  });

  it("finds an end marker split across chunks, and keeps text after it", () => {
    const d = new InputDecoder();
    expect(d.feed("\x1b[200~hello\x1b[20")).toEqual([]);
    const events = d.feed("1~z");
    expect(events[0]).toEqual({ type: "paste", text: "hello" });
    expect(events[1]).toMatchObject({ key: "char", text: "z" });
  });

  it("a 20000-line paste in 1000 chunks stays linear", () => {
    vi.useRealTimers();
    const d = new InputDecoder();
    const line = `${"abcdefghij".repeat(8)}\n`;
    d.feed("\x1b[200~");
    const started = Date.now();
    for (let i = 0; i < 1000; i++) d.feed(line.repeat(20));
    const events = d.feed("\x1b[201~");
    expect(events).toHaveLength(1);
    expect((events[0] as { text: string }).text.length).toBe(line.length * 20_000);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("Alt and Ctrl keys (TUI-RENDERER-15/16)", () => {
  it("Alt+Backspace is backspace with alt", () => {
    expect(decodeInput("\x1b\x7f")[0]).toMatchObject({ key: "backspace", alt: true });
    expect(decodeInput("\x1b\b")[0]).toMatchObject({ key: "backspace", alt: true });
  });

  it("Alt+Ctrl+letter is a ctrl+alt char, not a control byte in text", () => {
    expect(decodeInput("\x1b\x01")[0]).toMatchObject({
      key: "char",
      text: "a",
      ctrl: true,
      alt: true,
    });
  });

  it("0x08 is plain Backspace by default and Ctrl+Backspace where the terminal sends it so", () => {
    expect(new InputDecoder().feed("\b")[0]).toMatchObject({ key: "backspace", ctrl: false });
    expect(new InputDecoder({ ctrlBackspace: true }).feed("\b")[0]).toMatchObject({
      key: "backspace",
      ctrl: true,
    });
    expect(new InputDecoder({ ctrlBackspace: true }).feed("\x7f")[0]).toMatchObject({
      key: "backspace",
      ctrl: false,
    });
  });
});

describe("slow escape sequences (TUI-RENDERER-17)", () => {
  it("a timed-out CSI with parameters is dropped, not typed as digits", () => {
    const d = new InputDecoder();
    expect(d.feed("\x1b[1;5")).toEqual([]);
    expect(d.flush()).toEqual([]);
  });

  it("ESC [ alone still times out as Alt+[", () => {
    const d = new InputDecoder();
    d.feed("\x1b[");
    expect(d.flush()[0]).toMatchObject({ key: "char", text: "[", alt: true });
  });
});

describe("CRLF across chunks (TUI-RENDERER-18)", () => {
  it("a LF right after a CR chunk is the second half of CRLF", () => {
    let t = 0;
    const d = new InputDecoder({ now: () => t });
    expect(d.feed("\r")).toHaveLength(1);
    t += 2;
    expect(d.feed("\n")).toEqual([]);
  });

  it("a deliberate Ctrl+J later is a newline key", () => {
    let t = 0;
    const d = new InputDecoder({ now: () => t });
    d.feed("\r");
    t += 400;
    expect(d.feed("\n")[0]).toMatchObject({ key: "enter", shift: true });
  });
});

describe("UTF-8 across chunks (TUI-RENDERER-20)", () => {
  it("decodes a multi-byte character split between Buffers", () => {
    const d = new InputDecoder();
    const bytes = Buffer.from("日本😀", "utf8");
    const out: InputEvent[] = [];
    for (let i = 0; i < bytes.length; i++) out.push(...d.feed(bytes.subarray(i, i + 1)));
    expect(keys(out)).toEqual(["日", "本", "😀"]);
  });
});

describe("X10 mouse reports (TUI-RENDERER-23)", () => {
  it("never types the report into the composer", () => {
    // wheel up at column 10, row 5: button 64 + 32, x 10 + 32, y 5 + 32
    const report = `\x1b[M${String.fromCharCode(96, 42, 37)}`;
    const events = decodeInput(report);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "mouse", action: "wheel", x: 10, y: 5 });
  });

  it("waits for a report split across chunks", () => {
    const d = new InputDecoder();
    expect(d.feed("\x1b[M`")).toEqual([]);
    const events = d.feed("*%");
    expect(events[0]).toMatchObject({ type: "mouse", action: "wheel" });
  });

  it("decodes press and release", () => {
    const press = decodeInput(`\x1b[M${String.fromCharCode(32, 33 + 4, 33 + 2)}`)[0];
    expect(press).toMatchObject({ type: "mouse", action: "down", x: 5, y: 3 });
    const release = decodeInput(`\x1b[M${String.fromCharCode(35, 33 + 4, 33 + 2)}`)[0];
    expect(release).toMatchObject({ type: "mouse", action: "up" });
  });
});

describe("line mode (plain renderer)", () => {
  it("treats every LF as Enter", () => {
    const d = new InputDecoder({ lineMode: true });
    const events = d.feed("hi\n");
    expect(events[2]).toMatchObject({ key: "enter", shift: false });
  });
});
