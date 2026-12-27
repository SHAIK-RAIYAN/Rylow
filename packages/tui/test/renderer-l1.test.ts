import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { PlainRenderer } from "../src/renderer/adapter-plain.js";
import { createRenderer } from "../src/renderer/index.js";
import type { InputEvent, Line } from "../src/renderer/interface.js";
import { createVirtualTerm, ttyCaps } from "./helpers/virtual-term.js";

const text = (s: string): Line => [{ text: s }];
const ESC = String.fromCharCode(27);
const SGR_RE = new RegExp(`${ESC}\\[[0-9;]*m`, "g");

function capture() {
  let out = "";
  const stdout = {
    write: (s: string) => {
      out += s;
      return true;
    },
  } as unknown as NodeJS.WritableStream;
  return { stdout, get: () => out, clear: () => (out = "") };
}

function fakeStdin() {
  const e = new EventEmitter() as EventEmitter & {
    paused: boolean;
    raw: boolean | undefined;
    setRawMode: (m: boolean) => void;
    pause: () => void;
    resume: () => void;
    setEncoding: (enc: string) => void;
  };
  e.paused = false;
  e.raw = undefined;
  e.setRawMode = (m) => {
    e.raw = m;
  };
  e.pause = () => {
    e.paused = true;
  };
  e.resume = () => {
    e.paused = false;
  };
  e.setEncoding = () => {};
  return e;
}

describe("fullscreen mouse capture (TUI-RENDERER-08)", () => {
  it("captures the mouse by default and releases it on stop", async () => {
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps(), { stdout: c.stdout });
    await r.start({ mode: "fullscreen" });
    expect(c.get()).toContain("\x1b[?1000h\x1b[?1006h");
    c.clear();
    await r.stop();
    expect(c.get()).toContain("\x1b[?1006l\x1b[?1000l");
  });

  it("mouse: false leaves native selection alone and never touches mouse modes", async () => {
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps(), { stdout: c.stdout, mouse: false });
    await r.start({ mode: "fullscreen" });
    await r.stop();
    expect(c.get()).not.toContain("?1000");
    expect(c.get()).not.toContain("?1006");
  });

  it("inline mode never captures the mouse", async () => {
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps(), { stdout: c.stdout });
    await r.start({ mode: "inline" });
    await r.stop();
    expect(c.get()).not.toContain("?1000");
  });
});

describe("transcript on exit (TUI-RENDERER-24)", () => {
  const committed: Line[] = [
    text("Welcome to Rylow"),
    text("> fix the failing check"),
    [
      { text: "● ", style: "accent" },
      { text: "I looked at it.\tTab and \x1b[31mred\x1b[0m and an OSC \x1b]0;title\x07 end" },
    ],
    text("line a\r\nline b"),
    text("日本語のとても長い行".repeat(6)),
  ];

  it("prints the sanitized, wrapped transcript and the final line into normal scrollback", async () => {
    const vt = createVirtualTerm(40, 12);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 40, rows: 12 });
    await r.start({ mode: "fullscreen" });
    r.render({ committed, live: [text("> ")], cursor: { row: 0, col: 2 } });
    r.setFinalLine("Resume this session: rylow resume abc123");
    await r.stop("exit");
    await vt.flush();
    const screen = vt.content();
    expect(screen).toContain("Welcome to Rylow");
    expect(screen).toContain("> fix the failing check");
    expect(screen.join(" ")).toContain("Tab and red and an");
    expect(screen.join(" ")).toContain("OSC end");
    // CRLF inside a span becomes two rows; no control characters survive.
    expect(screen).toContain("line a");
    expect(screen).toContain("line b");
    expect([...vt.screen().join("")].some((ch) => ch.charCodeAt(0) < 32)).toBe(false);
    // CJK wraps to the width (no row wider than 39 columns).
    for (const row of screen) expect([...row].length).toBeLessThanOrEqual(40);
    expect(screen.at(-1)).toBe("Resume this session: rylow resume abc123");
    expect(screen.at(-2)).toBe("");
  });

  it("uses styling only as deep as the terminal color depth", async () => {
    for (const [depth, expectSgr] of [
      [0, false],
      [24, true],
    ] as const) {
      const c = capture();
      const r = new PiTuiRenderer(ttyCaps({ colorDepth: depth }), { stdout: c.stdout, cols: 60 });
      await r.start({ mode: "fullscreen" });
      r.render({ committed: [[{ text: "● hello", style: "error" }]], live: [text("")] });
      await r.stop();
      const afterLeave = c.get().split("\x1b[?1049l")[1] ?? "";
      expect(afterLeave).toContain("hello");
      // A foreground color (38;...) only when the terminal has color.
      expect(afterLeave.includes("38;")).toBe(expectSgr);
    }
  });

  it("is also printed by restoreTerminalSync (signals, crashes) exactly once", async () => {
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps(), { stdout: c.stdout, cols: 60 });
    await r.start({ mode: "fullscreen" });
    r.render({ committed: [text("kept line")], live: [text("")] });
    r.restoreTerminalSync();
    await r.stop();
    expect(c.get().split("kept line").length - 1).toBe(2); // once on screen, once in scrollback
  });

  it("a suspend does not dump the transcript", async () => {
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps(), { stdout: c.stdout, cols: 60 });
    await r.start({ mode: "fullscreen" });
    r.render({ committed: [text("kept line")], live: [text("")] });
    await r.stop("suspend");
    expect((c.get().split("\x1b[?1049l")[1] ?? "").includes("kept line")).toBe(false);
  });

  it("an empty conversation prints nothing but the final line", async () => {
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps(), { stdout: c.stdout, cols: 60 });
    await r.start({ mode: "fullscreen" });
    r.setFinalLine("bye \x1b[31m");
    await r.stop();
    const tail = (c.get().split("\x1b[?1049l")[1] ?? "").replace(SGR_RE, "");
    expect(tail.trim()).toBe("bye");
  });

  it("ASCII mode prints an ASCII transcript", async () => {
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps({ unicode: "ascii" }), { stdout: c.stdout, cols: 60 });
    await r.start({ mode: "fullscreen" });
    r.render({ committed: [text("✓ done · ╭─╮")], live: [text("")] });
    await r.stop();
    // biome-ignore lint/suspicious/noControlCharactersInRegex: asserting only ASCII is printed
    expect(/^[\x00-\x7f]*$/.test(c.get().split("\x1b[?1049l")[1] ?? "")).toBe(true);
  });
});

describe("scroll viewport (TUI-RENDERER-07, getMaxScroll, hint)", () => {
  it("exposes getMaxScroll and clamps scrollOffset to it", async () => {
    const vt = createVirtualTerm(60, 10);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 60, rows: 10 });
    await r.start({ mode: "fullscreen" });
    expect(r.getMaxScroll()).toBe(0);
    const committed = Array.from({ length: 30 }, (_, i) => text(`row-${i}`));
    r.render({ committed, live: [text("> ")], cursor: { row: 0, col: 2 } });
    // 10 rows, 1 live row: 9 chat rows visible of 30.
    expect(r.getMaxScroll()).toBe(21);
    r.render({ committed, live: [text("> ")], scrollOffset: 9999 });
    await vt.flush();
    expect(vt.viewport()[0]).toBe("row-0");
    await r.stop();
  });

  it("shows the new-lines hint, with an ASCII fallback, clipped to narrow widths", async () => {
    for (const [unicode, expected] of [
      ["full", "↓ 3 new lines · End to jump to latest"],
      ["ascii", "v 3 new lines - End to jump to latest"],
    ] as const) {
      const vt = createVirtualTerm(60, 10);
      const r = new PiTuiRenderer(ttyCaps({ unicode }), { stdout: vt.out, cols: 60, rows: 10 });
      await r.start({ mode: "fullscreen" });
      const committed = Array.from({ length: 30 }, (_, i) => text(`row-${i}`));
      r.render({ committed, live: [text("> ")], scrollOffset: 3 });
      // The hint counts rows that arrived after the person scrolled up.
      for (let i = 0; i < 3; i++) committed.push(text(`late-${i}`));
      r.render({ committed, live: [text("> ")], scrollOffset: r.getScrollOffset() });
      await vt.flush();
      expect(vt.viewport()[8]).toContain(expected);
      await r.stop();
    }
    const narrow = createVirtualTerm(20, 10);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: narrow.out, cols: 20, rows: 10 });
    await r.start({ mode: "fullscreen" });
    r.render({
      committed: Array.from({ length: 30 }, (_, i) => text(`row-${i}`)),
      live: [text("> ")],
      scrollOffset: 1,
    });
    await narrow.flush();
    expect(narrow.viewport()[8]?.length ?? 0).toBeLessThanOrEqual(19);
    await r.stop();
  });

  it("wraps only new committed lines on later frames", async () => {
    const vt = createVirtualTerm(40, 12);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 40, rows: 12 });
    await r.start({ mode: "fullscreen" });
    const long = "word ".repeat(40);
    const committed: Line[] = Array.from({ length: 2000 }, () => text(long));
    r.render({ committed, live: [text("> ")] });
    const bigStart = performance.now();
    for (let i = 0; i < 200; i++) {
      committed.push(text(`new ${i}`));
      r.render({ committed, live: [text(`> ${i}`)] });
    }
    // 200 frames over a 2000-line (~10k row) history: each only wraps the new line.
    expect(performance.now() - bigStart).toBeLessThan(2000);
    await vt.flush();
    expect(vt.viewport()[10]).toBe("new 199");
    await r.stop();
  });

  it("rebuilds the cache when the width changes or the history is replaced", async () => {
    const vt = createVirtualTerm(40, 8);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 40, rows: 8 });
    await r.start({ mode: "fullscreen" });
    const committed: Line[] = [text("alpha ".repeat(12))];
    r.render({ committed, live: [text("> ")] });
    const narrowRows = r.getMaxScroll();
    vt.out.columns = 20; // a real terminal reports its new size on stdout
    r.size.cols = 20;
    r.render({ committed, live: [text("> ")] });
    await vt.flush();
    expect(r.getMaxScroll()).toBeGreaterThanOrEqual(narrowRows);
    r.render({ committed: [text("replaced")], live: [text("> ")] });
    await vt.flush();
    expect(vt.viewport().join("\n")).toContain("replaced");
    expect(vt.viewport().join("\n")).not.toContain("alpha");
    await r.stop();
  });
});

describe("capability gating (TUI-RENDERER-27)", () => {
  it("does not push kitty flags on a terminal without kitty support, but keeps modifyOtherKeys", async () => {
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps({ kittyKeyboard: false }), { stdout: c.stdout });
    await r.start({ mode: "fullscreen" });
    expect(c.get()).not.toContain("\x1b[>1u");
    expect(c.get()).toContain("\x1b[>4;2m");
    await r.stop();
  });

  it("skips keyboard enhancement inside GNU screen", async () => {
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps({ kittyKeyboard: true, multiplexer: "screen" }), {
      stdout: c.stdout,
    });
    await r.start({ mode: "fullscreen" });
    await r.stop();
    expect(c.get()).not.toContain("\x1b[>1u");
    expect(c.get()).not.toContain("\x1b[>4;2m");
  });
});

describe("overlays in fullscreen (TUI-RENDERER-26)", () => {
  it("enterOverlay/exitOverlay do not leave the alternate screen", async () => {
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps(), { stdout: c.stdout });
    await r.start({ mode: "fullscreen" });
    c.clear();
    r.enterOverlay("x");
    r.exitOverlay("x");
    expect(c.get()).toBe("");
    await r.stop();
  });
});

describe("stdin EOF (TUI-RENDERER-19)", () => {
  it("flushes pending input and notifies listeners", async () => {
    const stdin = fakeStdin();
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps(), {
      stdout: c.stdout,
      stdin: stdin as unknown as NodeJS.ReadableStream,
    });
    const events: InputEvent[] = [];
    r.onInput((e) => events.push(e));
    let eof = 0;
    r.onEof(() => eof++);
    await r.start({ mode: "inline" });
    stdin.emit("data", "\x1b");
    stdin.emit("end");
    expect(events.some((e) => e.type === "key" && e.key === "escape")).toBe(true);
    expect(eof).toBe(1);
    await r.stop();
    expect(stdin.paused).toBe(true);
    expect(stdin.raw).toBe(false);
  });
});

describe("basic Unicode tier (GAP-TUI-INPUT-MODAL-AND-THEMES-11)", () => {
  it("draws square corners and no braille on a basic-Unicode console", async () => {
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps({ unicode: "basic" }), { stdout: c.stdout, cols: 40 });
    await r.start({ mode: "inline" });
    r.render({ committed: [text("╭──╮ ⠋ ╰──╯")], live: [text("")] });
    expect(c.get()).toContain("┌──┐ * └──┘");
    expect(c.get()).not.toMatch(/[╭╮╰╯⠀-⣿]/);
    await r.stop();
  });
});

describe("renderer choice (TUI-RENDERER-21)", () => {
  it("TERM=dumb on a TTY gets the plain renderer", () => {
    expect(createRenderer(ttyCaps(), { env: { TERM: "dumb" } })).toBeInstanceOf(PlainRenderer);
    expect(createRenderer(ttyCaps(), { env: { TERM: "xterm-256color" } })).toBeInstanceOf(
      PiTuiRenderer,
    );
  });
});

describe("PlainRenderer (TUI-RENDERER-02..06, 20)", () => {
  const plainCaps = () => ttyCaps();

  it("Enter submits a line typed in cooked mode, CRLF or LF", async () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
      const stdin = fakeStdin();
      const r = new PlainRenderer(plainCaps(), {
        stdout: capture().stdout,
        stdin: stdin as unknown as NodeJS.ReadableStream,
      });
      const events: InputEvent[] = [];
      r.onInput((e) => events.push(e));
      await r.start();
      stdin.emit("data", `hi${eol}`);
      const enters = events.filter((e) => e.type === "key" && e.key === "enter");
      expect(enters).toHaveLength(1);
      expect(enters[0]).toMatchObject({ shift: false });
      await r.stop();
    }
  });

  it("decodes UTF-8 split across stdin Buffers", async () => {
    const stdin = fakeStdin();
    const r = new PlainRenderer(plainCaps(), {
      stdout: capture().stdout,
      stdin: stdin as unknown as NodeJS.ReadableStream,
    });
    const chars: string[] = [];
    r.onInput((e) => {
      if (e.type === "key" && e.text) chars.push(e.text);
    });
    await r.start();
    const bytes = Buffer.from("日👨‍👩‍👧", "utf8");
    for (let i = 0; i < bytes.length; i++) stdin.emit("data", bytes.subarray(i, i + 1));
    expect(chars.join("")).toBe("日👨‍👩‍👧");
    await r.stop();
  });

  it("stop pauses stdin and detaches listeners so the process can exit", async () => {
    const stdin = fakeStdin();
    const r = new PlainRenderer(plainCaps(), {
      stdout: capture().stdout,
      stdin: stdin as unknown as NodeJS.ReadableStream,
    });
    await r.start();
    expect(stdin.listenerCount("data")).toBe(1);
    await r.stop();
    expect(stdin.paused).toBe(true);
    expect(stdin.listenerCount("data")).toBe(0);
    expect(stdin.listenerCount("end")).toBe(0);
  });

  it("shows the live region (approval card, prompt) in plain mode, once", async () => {
    const c = capture();
    const r = new PlainRenderer(plainCaps(), { stdout: c.stdout });
    await r.start();
    const card: Line[] = [
      text("Run command?"),
      text("npm test"),
      text("> 1. Yes"),
      text("  2. No"),
      text("> "),
    ];
    r.render({ committed: [], live: card, cursor: { row: 4, col: 2 } });
    r.render({ committed: [], live: card, cursor: { row: 4, col: 2 } });
    const out = c.get();
    expect(out).toBe("Run command?\nnpm test\n> 1. Yes\n  2. No\n>\n");
    expect(out.split("Run command?").length - 1).toBe(1);
    await r.stop();
  });

  it("does not echo what the user types in the composer row, and prints a fresh prompt after submit", async () => {
    const c = capture();
    const r = new PlainRenderer(plainCaps(), { stdout: c.stdout });
    await r.start();
    r.render({ committed: [], live: [text("> ")], cursor: { row: 0, col: 2 } });
    r.render({ committed: [], live: [text("> h")], cursor: { row: 0, col: 3 } });
    r.render({ committed: [], live: [text("> hi")], cursor: { row: 0, col: 4 } });
    expect(c.get()).toBe(">\n");
    r.render({ committed: [text("> hi")], live: [text("> ")], cursor: { row: 0, col: 2 } });
    // The terminal already echoed the typed line: not repeated when committed.
    expect(c.get()).toBe(">\n>\n");
    await r.stop();
  });

  it("does not re-announce a spinner row that only ticks", async () => {
    const c = capture();
    const r = new PlainRenderer(plainCaps(), { stdout: c.stdout });
    await r.start();
    for (let s = 1; s <= 5; s++) {
      r.render({ committed: [], live: [text(`✻ Working… (${s}s · esc to interrupt)`)] });
    }
    expect(c.get().trim().split("\n")).toHaveLength(1);
    await r.stop();
  });

  it("holds streaming text until it settles, prints it once, and flushes it on stop", async () => {
    const c = capture();
    const r = new PlainRenderer(plainCaps(), { stdout: c.stdout });
    await r.start();
    r.render({ committed: [], live: [text("Hello")] });
    r.render({ committed: [], live: [text("Hello there")] });
    r.render({ committed: [], live: [text("Hello there, friend")] });
    await r.stop();
    expect(c.get()).toBe("Hello there, friend\n");
  });

  it("screen reader mode announces only the new suffix as text grows", async () => {
    const c = capture();
    const r = new PlainRenderer(plainCaps(), { stdout: c.stdout, screenReader: true });
    await r.start();
    r.render({ committed: [], live: [text("Hello")] });
    r.render({ committed: [], live: [text("Hello there")] });
    r.render({ committed: [], live: [text("Hello there, friend")] });
    await r.stop();
    const lines = c.get().trim().split("\n");
    expect(lines[0]).toBe("Hello");
    expect(lines.join(" ")).toContain("friend");
    expect(c.get().split("Hello").length - 1).toBe(1);
  });

  it("sanitizes span text: no escape sequences reach the terminal", async () => {
    const c = capture();
    const r = new PlainRenderer(plainCaps(), { stdout: c.stdout });
    await r.start();
    const evil = "ok \x1b]0;pwned\x07\x1b[2J\x1b[31m red \x1b[Hbell\x07 tab\there\r\nnext";
    r.render({ committed: [text(evil)], live: [text(evil.replace("ok", "live"))] });
    await r.stop();
    // biome-ignore lint/suspicious/noControlCharactersInRegex: asserting absence of control characters
    expect(c.get()).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f]/);
    expect(c.get()).toContain("next");
  });

  it("onEof fires when stdin ends", async () => {
    const stdin = fakeStdin();
    const r = new PlainRenderer(plainCaps(), {
      stdout: capture().stdout,
      stdin: stdin as unknown as NodeJS.ReadableStream,
    });
    let eof = 0;
    r.onEof(() => eof++);
    await r.start();
    stdin.emit("end");
    expect(eof).toBe(1);
    await r.stop();
  });

  it("prints the final line on stop", async () => {
    const c = capture();
    const r = new PlainRenderer(plainCaps(), { stdout: c.stdout });
    await r.start();
    r.setFinalLine("Resume this session: rylow resume abc");
    await r.stop();
    expect(c.get().trim()).toBe("Resume this session: rylow resume abc");
  });
});

describe("review fixes (UX-L1-05)", () => {
  it("NO_COLOR: SGR in model text never reaches the exit transcript", async () => {
    const c = capture();
    const r = new PiTuiRenderer(ttyCaps({ colorDepth: 0 }), { stdout: c.stdout, cols: 60 });
    await r.start({ mode: "fullscreen" });
    r.render({ committed: [text("tab\there \x1b[31mred\x1b[0m")], live: [text("")] });
    await r.stop();
    const afterLeave = c.get().split("\x1b[?1049l")[1] ?? "";
    expect(afterLeave).toContain("red");
    expect(afterLeave).not.toContain("\x1b[31m");
  });

  it("plain: a streamed reply prints once, whole, not as fragments", async () => {
    const c = capture();
    const r = new PlainRenderer({ isTTY: false, unicode: "full" } as never, { stdout: c.stdout });
    await r.start();
    const sentence = "The quick brown fox jumps over the lazy dog";
    const words = sentence.split(" ");
    for (let i = 3; i <= words.length; i++) {
      r.render({ committed: [], live: [text(words.slice(0, i).join(" "))] });
    }
    r.render({ committed: [text(sentence)], live: [text("")] });
    await r.stop();
    expect(c.get().trim().split("\n")).toEqual([sentence]);
  });

  it("plain: a suspend does not print the resume hint", async () => {
    const c = capture();
    const r = new PlainRenderer({ isTTY: false, unicode: "full" } as never, { stdout: c.stdout });
    await r.start();
    r.setFinalLine("Resume this session: rylow resume abc");
    await r.stop("suspend");
    expect(c.get()).not.toContain("Resume");
  });

  it("plain: a status row that changes only in its number is announced again", async () => {
    const c = capture();
    const r = new PlainRenderer({ isTTY: false, unicode: "full" } as never, {
      stdout: c.stdout,
      screenReader: true,
    });
    await r.start();
    r.render({ committed: [], live: [text("Network error, retry in 5s")] });
    r.render({ committed: [], live: [text("Network error, retry in 3s")] });
    await r.stop();
    expect(c.get()).toContain("5s");
    expect(c.get()).toContain("3s");
  });
});
