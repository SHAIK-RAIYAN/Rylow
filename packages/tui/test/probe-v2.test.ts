import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyProbeResult,
  detectCaps,
  isTmuxControlMode,
  PROBE_QUERY,
  ProbeParser,
  probeTimeoutMs,
  resolveScreenMode,
  shouldProbe,
} from "../src/caps/index.js";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { decodeInput, InputDecoder } from "../src/renderer/input.js";
import type { Frame, InputEvent } from "../src/renderer/interface.js";
import { notificationSequence, sanitizeNotification } from "../src/renderer/notify.js";
import { rylowLightTheme } from "../src/theme/themes/index.js";
import { ttyCaps } from "./helpers/virtual-term.js";

const FULL_REPLY =
  "\x1b[?2026;2$y\x1b[?2027;1$y\x1b[?0u\x1bP>|WezTerm 20240203\x1b\\\x1b]11;rgb:ffff/ffff/ffff\x07\x1b[?62;4c";

describe("ProbeParser", () => {
  it("reads a full reply stream and swallows every reply", () => {
    const p = new ProbeParser();
    expect(p.feed(FULL_REPLY)).toBe("");
    expect(p.result).toMatchObject({
      complete: true,
      synchronizedOutput: true,
      graphemeClusters: true,
      kittyKeyboard: true,
      terminal: { name: "WezTerm", version: "20240203" },
      background: { r: 255, g: 255, b: 255, source: "osc11" },
    });
  });

  it("handles a reply cut at every byte boundary", () => {
    for (let cut = 1; cut < FULL_REPLY.length; cut++) {
      const p = new ProbeParser();
      const out = p.feed(FULL_REPLY.slice(0, cut)) + p.feed(FULL_REPLY.slice(cut));
      expect(out, `cut at ${cut}`).toBe("");
      expect(p.result.complete, `cut at ${cut}`).toBe(true);
      expect(p.result.kittyKeyboard).toBe(true);
    }
  });

  it("passes typing through, in order, around the replies", () => {
    const p = new ProbeParser();
    expect(p.feed(`ab\x1b[?62;c\x1b[Acd`)).toBe("ab\x1b[Acd");
  });

  it("reads kitty as supported only when answered, and DECRQM state 0 as unsupported", () => {
    const p = new ProbeParser();
    p.feed("\x1b[?2026;0$y\x1b[?1;2c");
    expect(p.result.synchronizedOutput).toBe(false);
    expect(p.result.kittyKeyboard).toBeUndefined();
  });

  it("parses XTVERSION in both shapes", () => {
    const a = new ProbeParser();
    a.feed("\x1bP>|kitty(0.32.2)\x1b\\");
    expect(a.result.terminal).toEqual({ name: "kitty", version: "0.32.2" });
    const b = new ProbeParser();
    b.feed("\x1bP>|tmux 3.4\x1b\\");
    expect(b.result.terminal).toEqual({ name: "tmux", version: "3.4" });
  });

  it("holds a reply that never finishes and releases it on flush", () => {
    const p = new ProbeParser();
    expect(p.feed("x\x1b]11;rgb:00")).toBe("x");
    expect(p.flush()).toBe("\x1b]11;rgb:00");
  });

  it("never lowers env-detected caps when nothing answered", () => {
    const base = ttyCaps({ synchronizedOutput: true, kittyKeyboard: true });
    const p = new ProbeParser();
    p.timeout();
    expect(applyProbeResult(base, p.result)).toEqual(base);
  });

  it("sends DA1 last", () => {
    expect(PROBE_QUERY.endsWith("\x1b[c")).toBe(true);
    expect(PROBE_QUERY).toContain("\x1b[?2026$p");
    expect(PROBE_QUERY).toContain("\x1b[?2027$p");
    expect(PROBE_QUERY).toContain("\x1b[?u");
    expect(PROBE_QUERY).toContain("\x1b[>0q");
    expect(PROBE_QUERY).toContain("\x1b]11;?");
  });

  it("uses 150 ms locally and 1 s over SSH", () => {
    expect(probeTimeoutMs(detectCaps({}, { isTTY: true }))).toBe(150);
    expect(probeTimeoutMs(detectCaps({ SSH_CONNECTION: "1 2 3 4" }, { isTTY: true }))).toBe(1000);
    expect(probeTimeoutMs(detectCaps({ SSH_TTY: "/dev/pts/1" }, { isTTY: true }))).toBe(1000);
  });

  it("skips the probe for non-TTY, dumb terminals and GNU screen", () => {
    expect(shouldProbe(ttyCaps({ isTTY: false }), {})).toBe(false);
    expect(shouldProbe(ttyCaps(), { TERM: "dumb" })).toBe(false);
    expect(shouldProbe(ttyCaps({ multiplexer: "screen" }), {})).toBe(false);
    expect(shouldProbe(ttyCaps({ multiplexer: "tmux" }), {})).toBe(true);
    expect(shouldProbe(ttyCaps(), {})).toBe(true);
  });
});

function fakeStdin() {
  const e = new EventEmitter() as EventEmitter & Record<string, unknown>;
  e.setRawMode = () => {};
  e.pause = () => {};
  e.resume = () => {};
  e.setEncoding = () => {};
  return e;
}

function rig(opts: Partial<ConstructorParameters<typeof PiTuiRenderer>[1]> = {}, caps = ttyCaps()) {
  const stdin = fakeStdin();
  let out = "";
  const stdout = {
    write: (s: string) => {
      out += s;
      return true;
    },
  } as unknown as NodeJS.WritableStream;
  const r = new PiTuiRenderer(caps, {
    stdout,
    stdin: stdin as unknown as NodeJS.ReadableStream,
    cols: 40,
    rows: 10,
    env: {},
    ...opts,
  });
  const events: InputEvent[] = [];
  r.onInput((e) => events.push(e));
  return {
    r,
    stdin,
    events,
    out: () => out,
    clear: () => {
      out = "";
    },
  };
}

const frame = (s: string): Frame => ({ committed: [], live: [[{ text: s, style: "text" }]] });

describe("renderer probe", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends the query once, never delays the first frame, and keeps replies out of the input", async () => {
    const t = rig({ probe: true });
    await t.r.start({ mode: "inline" });
    expect(t.out()).toContain(PROBE_QUERY);
    t.r.render(frame("hello"));
    expect(t.out()).toContain("hello");
    expect(t.r.getProbeResult()).toBeUndefined();
    t.stdin.emit("data", "\x1b[?2026;1$y\x1b[?u\x1b[?62;c");
    expect(t.events).toEqual([]);
    expect(t.r.caps.synchronizedOutput).toBe(true);
    expect(t.r.caps.kittyKeyboard).toBe(true);
    expect(t.r.getProbeResult()?.complete).toBe(true);
    await t.r.stop();
  });

  it("pushes kitty keyboard flags only once the terminal reports support", async () => {
    const t = rig({ probe: true });
    await t.r.start({ mode: "inline" });
    expect(t.out()).not.toContain("\x1b[>1u");
    t.clear();
    t.stdin.emit("data", "\x1b[?0u\x1b[?62;c");
    expect(t.out()).toContain("\x1b[>1u");
    t.clear();
    await t.r.stop();
    expect(t.out()).toContain("\x1b[<u");
  });

  it("never pushes kitty under GNU screen and never probes there", async () => {
    const t = rig({ probe: true }, ttyCaps({ multiplexer: "screen" }));
    await t.r.start({ mode: "inline" });
    expect(t.out()).not.toContain(PROBE_QUERY);
    await t.r.stop();
  });

  it("ends the probe at the time limit when nothing answers, and a late reply never reaches the composer", async () => {
    const t = rig({ probe: true });
    await t.r.start({ mode: "inline" });
    vi.advanceTimersByTime(149);
    expect(t.r.getProbeResult()).toBeUndefined();
    vi.advanceTimersByTime(2);
    expect(t.r.getProbeResult()).toMatchObject({ timedOut: true, complete: false });
    expect(t.r.caps.kittyKeyboard).toBe(false);
    // A reply that arrives after the limit is still not typing.
    t.stdin.emit("data", "\x1b[?2026;1$y\x1b]11;rgb:00/00/00\x07\x1bP>|xterm(388)\x1b\\\x1b[?62;c");
    expect(t.events).toEqual([]);
    await t.r.stop();
  });

  it("waits 1 s over SSH", async () => {
    const t = rig({ probe: true }, ttyCaps({ remote: true }));
    await t.r.start({ mode: "inline" });
    vi.advanceTimersByTime(999);
    expect(t.r.getProbeResult()).toBeUndefined();
    vi.advanceTimersByTime(2);
    expect(t.r.getProbeResult()?.timedOut).toBe(true);
    await t.r.stop();
  });

  it("handles replies split across chunks and typing mixed in", async () => {
    const t = rig({ probe: true });
    await t.r.start({ mode: "inline" });
    t.stdin.emit("data", "a\x1b]11;rgb:ffff/ff");
    t.stdin.emit("data", "ff/ffff\x07b\x1b[?62;");
    t.stdin.emit("data", "c");
    expect(t.events.map((e) => (e.type === "key" ? e.text : e.type))).toEqual(["a", "b"]);
    expect(t.r.getProbeResult()?.background).toMatchObject({ r: 255, g: 255, b: 255 });
    await t.r.stop();
  });

  it("never probes twice, even after stop and start", async () => {
    const t = rig({ probe: true });
    await t.r.start({ mode: "inline" });
    t.stdin.emit("data", "\x1b[?62;c");
    await t.r.stop();
    t.clear();
    await t.r.start({ mode: "inline" });
    expect(t.out()).not.toContain(PROBE_QUERY);
    await t.r.stop();
  });

  it("does not probe unless asked", async () => {
    const t = rig();
    await t.r.start({ mode: "inline" });
    expect(t.out()).not.toContain(PROBE_QUERY);
    await t.r.stop();
  });

  it("switches an auto theme to the probed background with one repaint", async () => {
    const seen: number[] = [];
    const t = rig(
      {
        probe: true,
        themeForBackground: (bg) => {
          seen.push(bg.r);
          return bg.r > 128 ? rylowLightTheme : undefined;
        },
      },
      ttyCaps({ colorDepth: 24 }),
    );
    await t.r.start({ mode: "inline" });
    t.r.render(frame("hello"));
    t.clear();
    t.stdin.emit("data", "\x1b]11;rgb:ffff/ffff/ffff\x07\x1b[?62;c");
    expect(seen).toEqual([255]);
    expect(t.r.getResolver().getTheme().name).toBe("rylow-light");
    // One repaint of the live region.
    expect(t.out().match(/hello/g)?.length).toBe(1);
    await t.r.stop();
  });

  it("notifies probe listeners once", async () => {
    const t = rig({ probe: true });
    const got: unknown[] = [];
    t.r.onProbe((r) => got.push(r));
    await t.r.start({ mode: "inline" });
    t.stdin.emit("data", "\x1b[?62;c");
    vi.advanceTimersByTime(2000);
    expect(got).toHaveLength(1);
    await t.r.stop();
  });
});

describe("focus events and notify", () => {
  it("asks for focus events only when opted in, and restores on stop", async () => {
    const off = rig();
    await off.r.start({ mode: "inline" });
    expect(off.out()).not.toContain("?1004h");
    await off.r.stop();

    const on = rig({ focusEvents: true });
    await on.r.start({ mode: "inline" });
    expect(on.out()).toContain("\x1b[?1004h");
    on.clear();
    await on.r.stop();
    expect(on.out()).toContain("\x1b[?1004l");
  });

  it("tracks focus and rings the bell only while unfocused", async () => {
    const t = rig({ focusEvents: true });
    await t.r.start({ mode: "inline" });
    expect(t.r.isFocused()).toBe(true);
    t.clear();
    t.r.notify("Approval needed");
    expect(t.out()).toBe("");
    t.stdin.emit("data", "\x1b[O");
    expect(t.r.isFocused()).toBe(false);
    expect(t.events).toEqual([{ type: "focus", focused: false }]);
    t.r.notify("Approval needed");
    expect(t.out()).toBe("\x07");
    t.stdin.emit("data", "\x1b[I");
    expect(t.r.isFocused()).toBe(true);
    await t.r.stop();
  });

  it("uses OSC 9 on terminals that show it, and the bell elsewhere", () => {
    const wt = {
      multiplexer: null,
      terminal: { source: "unknown" as const },
      windowsConsole: "windows-terminal" as const,
    };
    expect(notificationSequence("Needs you", wt)).toBe("\x1b]9;Needs you\x07");
    const iterm = {
      multiplexer: null,
      terminal: { name: "iTerm.app", source: "TERM_PROGRAM" as const },
    };
    expect(notificationSequence("Needs you", iterm)).toBe("\x1b]9;Needs you\x07");
    const tmux = { ...iterm, multiplexer: "tmux" as const };
    expect(notificationSequence("Needs you", tmux)).toBe("\x07");
    expect(
      notificationSequence("x", { multiplexer: null, terminal: { name: "xterm", source: "env" } }),
    ).toBe("\x07");
  });

  it("strips control characters and caps the length", () => {
    expect(sanitizeNotification("a\x1b]0;evil\x07\nb")).not.toMatch(/\p{Cc}/u);
    expect(sanitizeNotification("x".repeat(500)).length).toBe(120);
  });

  it("focus sequences are plain input unless focus events were requested", () => {
    expect(decodeInput("\x1b[I")).toEqual([]);
    const d = new InputDecoder({ focusEvents: true });
    expect(d.feed("\x1b[I")).toEqual([{ type: "focus", focused: true }]);
  });
});

describe("win32-input-mode", () => {
  const rec = (vk: number, uc: number, kd = 1, cs = 0, rc = 1) =>
    `\x1b[${vk};0;${uc};${kd};${cs};${rc}_`;

  it("decodes characters, ignores key-up records and bare modifiers", () => {
    const ev = decodeInput(
      rec(65, 97) + rec(65, 97, 0) + rec(16, 0, 1, 0x10) + rec(66, 66, 1, 0x10),
    );
    expect(ev.map((e) => (e.type === "key" ? e.text : e.type))).toEqual(["a", "B"]);
  });

  it("decodes Enter, Shift+Enter, Backspace, Tab, Esc and Ctrl+letters", () => {
    const ev = decodeInput(
      rec(13, 13) +
        rec(13, 13, 1, 0x10) +
        rec(8, 8) +
        rec(9, 9) +
        rec(27, 27) +
        rec(67, 3, 1, 0x08),
    );
    expect(ev).toMatchObject([
      { key: "enter", shift: false },
      { key: "enter", shift: true },
      { key: "backspace" },
      { key: "tab" },
      { key: "escape" },
      { key: "char", ctrl: true, text: "c" },
    ]);
  });

  it("decodes arrows and navigation keys that carry no character", () => {
    const ev = decodeInput(rec(38, 0) + rec(40, 0) + rec(33, 0) + rec(46, 0, 1, 0x08));
    expect(ev).toMatchObject([
      { key: "up" },
      { key: "down" },
      { key: "pageup" },
      { key: "delete", ctrl: true },
    ]);
  });

  it("types AltGr characters as plain text and drops lone surrogates", () => {
    const ev = decodeInput(rec(81, 64, 1, 0x0c | 0x02) + rec(0, 0xd83d));
    expect(ev).toMatchObject([{ key: "char", text: "@", alt: false, ctrl: false }]);
    expect(ev).toHaveLength(1);
  });

  it("never leaks digits when a record is cut by the escape timeout", () => {
    const d = new InputDecoder();
    expect(d.feed("\x1b[65;0;97;1")).toEqual([]);
    expect(d.flush()).toEqual([]);
  });
});

describe("screen mode", () => {
  it("is fullscreen by default and inline by setting, flag, screen reader or tmux -CC", () => {
    expect(resolveScreenMode({ env: {} })).toBe("fullscreen");
    expect(resolveScreenMode({ setting: "inline", env: {} })).toBe("inline");
    expect(resolveScreenMode({ setting: "fullscreen", noAltScreen: true, env: {} })).toBe("inline");
    expect(resolveScreenMode({ screenReader: true, env: {} })).toBe("inline");
    expect(resolveScreenMode({ env: { RYLOW_SCREEN_READER: "1" } })).toBe("inline");
    expect(resolveScreenMode({ env: { RYLOW_TMUX_CC: "1" } })).toBe("inline");
    expect(
      resolveScreenMode({
        env: { TMUX: "/tmp/x,1,0", TERM_PROGRAM: "tmux", TMUX_CONTROL_MODE: "1" },
      }),
    ).toBe("inline");
    expect(isTmuxControlMode({ TMUX: "/tmp/x", TERM_PROGRAM: "tmux" })).toBe(false);
  });

  it("an inline renderer never enters the alternate screen", async () => {
    const t = rig({ screen: "inline" });
    await t.r.start({ mode: "fullscreen" });
    expect(t.out()).not.toContain("\x1b[?1049h");
    await t.r.stop();
    const f = rig({ screen: "fullscreen" });
    await f.r.start({ mode: "fullscreen" });
    expect(f.out()).toContain("\x1b[?1049h");
    await f.r.stop();
  });
});

describe("resize re-check on render (Windows has no SIGWINCH)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("picks up a new stdout size on the next render, once, and tells listeners once", async () => {
    const stdout = {
      columns: 40,
      rows: 10,
      writes: [] as string[],
    } as unknown as NodeJS.WritableStream & {
      columns: number;
      rows: number;
      writes: string[];
    };
    (stdout as { write: (s: string) => boolean }).write = (s: string) => {
      stdout.writes.push(s);
      return true;
    };
    const r = new PiTuiRenderer(ttyCaps(), {
      stdout,
      stdin: fakeStdin() as never,
      cols: 40,
      rows: 10,
      env: {},
    });
    const sizes: Array<{ cols: number; rows: number }> = [];
    r.onResize((s) => sizes.push(s));
    await r.start({ mode: "fullscreen" });
    r.render(frame("a"));
    stdout.writes.length = 0;
    r.render(frame("a"));
    expect(stdout.writes).toEqual([]); // no spurious redraw
    stdout.columns = 60;
    r.render(frame("a"));
    expect(r.size.cols).toBe(60);
    // One full repaint per resize burst: it lands once the resize debounce fires.
    vi.advanceTimersByTime(100);
    expect(sizes).toEqual([{ cols: 60, rows: 10 }]);
    r.render(frame("a"));
    expect(stdout.writes.join("")).toContain("\x1b[2J"); // repainted at the new size
    stdout.writes.length = 0;
    r.render(frame("a"));
    expect(stdout.writes).toEqual([]); // and only once
    expect(sizes).toEqual([{ cols: 60, rows: 10 }]);
    await r.stop();
  });
});
