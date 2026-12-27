import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import {
  detectCaps,
  identifyTerminal,
  parseOsc11,
  probeTerminal,
  resolveColorDepth,
  resolveUnicode,
  validateTerminalCapsAgainstMatrix,
} from "../src/caps/index.js";

function fakeTty() {
  const input = new EventEmitter() as EventEmitter & {
    isRaw: boolean;
    paused: boolean;
    readableFlowing: boolean | null;
    rawCalls: boolean[];
    setRawMode: (m: boolean) => void;
    pause: () => void;
    resume: () => void;
  };
  input.isRaw = false;
  input.paused = false;
  input.readableFlowing = null;
  input.rawCalls = [];
  input.setRawMode = (m) => {
    input.isRaw = m;
    input.rawCalls.push(m);
  };
  input.pause = () => {
    input.paused = true;
    input.readableFlowing = false;
  };
  input.resume = () => {
    input.paused = false;
    input.readableFlowing = true;
  };
  return input;
}

describe("probeTerminal leaves the terminal as it found it (TUI-RENDERER-10/11)", () => {
  it("uses raw mode during the probe, restores it and pauses stdin so the process can exit", async () => {
    const input = fakeTty();
    const seenRaw: boolean[] = [];
    const output = {
      write: () => {
        seenRaw.push(input.isRaw);
        queueMicrotask(() => input.emit("data", Buffer.from("\x1b[?1;2c")));
        return true;
      },
    };
    await probeTerminal(
      input as unknown as NodeJS.ReadableStream,
      output as unknown as NodeJS.WritableStream,
      {},
      { isTTY: true, timeoutMs: 50 },
    );
    expect(seenRaw).toEqual([true]);
    expect(input.isRaw).toBe(false);
    expect(input.rawCalls).toEqual([true, false]);
    expect(input.paused).toBe(true);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("also cleans up when the terminal never answers", async () => {
    const input = fakeTty();
    await probeTerminal(
      input as unknown as NodeJS.ReadableStream,
      { write: () => true } as unknown as NodeJS.WritableStream,
      {},
      { isTTY: true, timeoutMs: 10 },
    );
    expect(input.isRaw).toBe(false);
    expect(input.paused).toBe(true);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("keeps stdin flowing and raw if it already was", async () => {
    const input = fakeTty();
    input.isRaw = true;
    input.readableFlowing = true;
    await probeTerminal(
      input as unknown as NodeJS.ReadableStream,
      { write: () => true } as unknown as NodeJS.WritableStream,
      {},
      { isTTY: true, timeoutMs: 10 },
    );
    expect(input.isRaw).toBe(true);
    expect(input.paused).toBe(false);
  });

  it("does not touch stdin when probing is skipped or stdout is not a TTY", async () => {
    const input = fakeTty();
    await probeTerminal(
      input as unknown as NodeJS.ReadableStream,
      { write: () => true } as unknown as NodeJS.WritableStream,
      {},
      { isTTY: false },
    );
    await probeTerminal(
      input as unknown as NodeJS.ReadableStream,
      { write: () => true } as unknown as NodeJS.WritableStream,
      {},
      { isTTY: true, skipProbe: true },
    );
    expect(input.rawCalls).toEqual([]);
    expect(input.paused).toBe(false);
  });
});

describe("parseOsc11 scales every digit count (TUI-RENDERER-30)", () => {
  it("1, 2, 3 and 4 digit channels", () => {
    expect(parseOsc11("\x1b]11;rgb:f/0/8\x07")).toMatchObject({ r: 255, g: 0, b: 136 });
    expect(parseOsc11("\x1b]11;rgb:ff/00/80\x07")).toMatchObject({ r: 255, g: 0, b: 128 });
    expect(parseOsc11("\x1b]11;rgb:fff/000/800\x07")).toMatchObject({ r: 255, g: 0, b: 128 });
    expect(parseOsc11("\x1b]11;rgb:ffff/0000/8000\x07")).toMatchObject({ r: 255, g: 0, b: 128 });
    // A light background is not read as black.
    expect(parseOsc11("\x1b]11;rgb:f/f/f\x07")).toMatchObject({ r: 255, g: 255, b: 255 });
  });
});

describe("FORCE_COLOR is a floor (GAP-TUI-INPUT-MODAL-AND-THEMES-17)", () => {
  it("does not cap a truecolor terminal at 16 colors", () => {
    expect(resolveColorDepth({ FORCE_COLOR: "1", COLORTERM: "truecolor" }, true, "linux")).toBe(24);
    expect(resolveColorDepth({ FORCE_COLOR: "true", WT_SESSION: "x" }, true, "win32")).toBe(24);
    expect(resolveColorDepth({ FORCE_COLOR: "1", TERM: "xterm-256color" }, true, "linux")).toBe(8);
  });

  it("still forces color on a non-TTY, and 0/false force it off", () => {
    expect(resolveColorDepth({ FORCE_COLOR: "1" }, false, "linux")).toBe(4);
    expect(resolveColorDepth({ FORCE_COLOR: "3" }, false, "linux")).toBe(24);
    expect(resolveColorDepth({ FORCE_COLOR: "0", COLORTERM: "truecolor" }, true, "linux")).toBe(0);
    expect(resolveColorDepth({ FORCE_COLOR: "false", COLORTERM: "truecolor" }, true, "linux")).toBe(
      0,
    );
  });

  it("NO_COLOR wins over FORCE_COLOR", () => {
    expect(resolveColorDepth({ NO_COLOR: "1", FORCE_COLOR: "3" }, true, "linux")).toBe(0);
  });
});

describe("hyperlinks are not color (GAP-TUI-INPUT-MODAL-AND-THEMES-18)", () => {
  it("NO_COLOR keeps OSC 8 links on a terminal that supports them", () => {
    const caps = detectCaps(
      { NO_COLOR: "1", TERM_PROGRAM: "iTerm.app", TERM: "xterm-256color" },
      { isTTY: true, platform: "darwin" },
    );
    expect(caps.colorDepth).toBe(0);
    expect(caps.hyperlinks).toBe(true);
  });

  it("is off when not a TTY or inside a multiplexer", () => {
    expect(
      detectCaps({ TERM_PROGRAM: "iTerm.app" }, { isTTY: false, platform: "darwin" }).hyperlinks,
    ).toBe(false);
    expect(
      detectCaps({ TERM_PROGRAM: "iTerm.app", TMUX: "/tmp/x" }, { isTTY: true, platform: "darwin" })
        .hyperlinks,
    ).toBe(false);
  });

  it("detects kitty, WezTerm, Alacritty and modern VTE", () => {
    for (const env of [
      { TERM: "xterm-kitty" },
      { TERM_PROGRAM: "WezTerm" },
      { TERM: "alacritty" },
      { TERM: "xterm-256color", VTE_VERSION: "7603" },
    ]) {
      expect(detectCaps(env, { isTTY: true, platform: "linux" }).hyperlinks).toBe(true);
    }
    expect(
      detectCaps(
        { TERM: "xterm-256color", VTE_VERSION: "4000" },
        { isTTY: true, platform: "linux" },
      ).hyperlinks,
    ).toBe(false);
  });
});

describe("Windows console identity (TUI-RENDERER-29)", () => {
  const win = (env: NodeJS.ProcessEnv) => detectCaps(env, { isTTY: true, platform: "win32" });

  it("only a bare console is conhost", () => {
    expect(win({}).windowsConsole).toBe("conhost");
    expect(win({}).unicode).toBe("basic");
  });

  it("WezTerm, Alacritty, ConEmu and Git Bash are not downgraded to conhost", () => {
    for (const env of [
      { TERM_PROGRAM: "WezTerm" },
      { TERM: "alacritty" },
      { ConEmuANSI: "ON" },
      { TERM: "xterm-256color", TERM_PROGRAM: "mintty" },
    ]) {
      const caps = win(env);
      expect(caps.windowsConsole).toBe("other");
      expect(caps.unicode).toBe("full");
    }
  });

  it("Windows Terminal and VS Code keep their identity", () => {
    expect(win({ WT_SESSION: "1" }).windowsConsole).toBe("windows-terminal");
    expect(win({ TERM_PROGRAM: "vscode" }).windowsConsole).toBe("vscode");
  });
});

describe("TERM=dumb (GAP-TUI-INPUT-MODAL-AND-THEMES-15)", () => {
  it("is ASCII", () => {
    expect(resolveUnicode({ TERM: "dumb", LANG: "en_US.UTF-8" }, "linux")).toBe("ascii");
    expect(
      detectCaps({ TERM: "dumb", LANG: "en_US.UTF-8" }, { isTTY: true, platform: "linux" }).unicode,
    ).toBe("ascii");
  });
});

describe("detect agrees with the matrix (GAP-TUI-INPUT-MODAL-AND-THEMES-12..16)", () => {
  const rows: Array<{
    id: string;
    platform: string;
    env: NodeJS.ProcessEnv;
  }> = [
    { id: "windows-terminal", platform: "win32", env: { WT_SESSION: "1" } },
    { id: "conhost", platform: "win32", env: {} },
    { id: "vscode", platform: "linux", env: { TERM_PROGRAM: "vscode", COLORTERM: "truecolor" } },
    { id: "iterm2", platform: "darwin", env: { TERM_PROGRAM: "iTerm.app" } },
    {
      id: "terminal-app",
      platform: "darwin",
      env: { TERM_PROGRAM: "Apple_Terminal", TERM: "xterm-256color" },
    },
    { id: "ghostty", platform: "linux", env: { TERM_PROGRAM: "ghostty" } },
    { id: "kitty", platform: "linux", env: { TERM: "xterm-kitty" } },
    { id: "wezterm", platform: "linux", env: { TERM_PROGRAM: "WezTerm" } },
    { id: "alacritty", platform: "linux", env: { TERM: "alacritty", COLORTERM: "truecolor" } },
    {
      id: "gnome-terminal",
      platform: "linux",
      env: { TERM: "xterm-256color", COLORTERM: "truecolor", VTE_VERSION: "7800" },
    },
    { id: "xterm", platform: "linux", env: { TERM: "xterm-256color" } },
    {
      id: "tmux",
      platform: "linux",
      env: { TERM: "screen-256color", TMUX: "/tmp/tmux-1/default" },
    },
  ];

  for (const row of rows) {
    it(`${row.id}: detectCaps matches its matrix row and identifyTerminal names it`, () => {
      const env = { LANG: "en_US.UTF-8", ...row.env };
      const caps = detectCaps(env, { isTTY: true, platform: row.platform });
      const check = validateTerminalCapsAgainstMatrix(row.id, caps);
      expect(check.differences).toEqual([]);
      expect(identifyTerminal(caps, env)?.id).toBe(row.id);
    });
  }

  it("a dumb terminal and a pipe are the dumb-ci row", () => {
    const dumb = detectCaps({ TERM: "dumb" }, { isTTY: true, platform: "linux" });
    expect(validateTerminalCapsAgainstMatrix("dumb-ci", dumb).differences).toEqual([]);
    const pipe = detectCaps({}, { isTTY: false, platform: "linux" });
    expect(identifyTerminal(pipe, {})?.id).toBe("dumb-ci");
  });

  it("validation reports hyperlink and Unicode differences", () => {
    const caps = detectCaps({ TERM: "dumb" }, { isTTY: true, platform: "linux" });
    const result = validateTerminalCapsAgainstMatrix("iterm2", caps);
    expect(result.valid).toBe(false);
    expect(result.differences.join("\n")).toContain("hyperlinks");
    expect(result.differences.join("\n")).toContain("Unicode");
  });
});
