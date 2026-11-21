import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { detectCaps, parseOsc11, probeTerminal, resolveColorDepth } from "../src/caps/index.js";

describe("Terminal Capabilities Detection (M0-T10)", () => {
  describe("resolveColorDepth heuristics", () => {
    it("NO_COLOR disables color (depth 0)", () => {
      const depth = resolveColorDepth({ NO_COLOR: "1", COLORTERM: "truecolor" }, true, "linux");
      expect(depth).toBe(0);
    });

    it("NO_COLOR empty string does not disable color", () => {
      const depth = resolveColorDepth({ NO_COLOR: "", COLORTERM: "truecolor" }, true, "linux");
      expect(depth).toBe(24);
    });

    it("FORCE_COLOR maps values correctly", () => {
      expect(resolveColorDepth({ FORCE_COLOR: "0" }, false, "linux")).toBe(0);
      expect(resolveColorDepth({ FORCE_COLOR: "1" }, false, "linux")).toBe(4);
      expect(resolveColorDepth({ FORCE_COLOR: "2" }, false, "linux")).toBe(8);
      expect(resolveColorDepth({ FORCE_COLOR: "3" }, false, "linux")).toBe(24);
      expect(resolveColorDepth({ FORCE_COLOR: "true" }, false, "linux")).toBe(4);
      expect(resolveColorDepth({ FORCE_COLOR: "false" }, false, "linux")).toBe(0);
    });

    it("non-TTY without FORCE_COLOR defaults to 0", () => {
      const depth = resolveColorDepth({ COLORTERM: "truecolor" }, false, "linux");
      expect(depth).toBe(0);
    });

    it("TERM=dumb disables color (depth 0)", () => {
      const depth = resolveColorDepth({ TERM: "dumb" }, true, "linux");
      expect(depth).toBe(0);
    });

    it("COLORTERM=truecolor or 24bit resolves to 24-bit", () => {
      expect(resolveColorDepth({ COLORTERM: "truecolor" }, true, "linux")).toBe(24);
      expect(resolveColorDepth({ COLORTERM: "24bit" }, true, "linux")).toBe(24);
    });

    it("WT_SESSION on Windows resolves to 24-bit", () => {
      const depth = resolveColorDepth({ WT_SESSION: "some-guid" }, true, "win32");
      expect(depth).toBe(24);
    });

    it("TERM_PROGRAM allowlist resolves to 24-bit", () => {
      expect(resolveColorDepth({ TERM_PROGRAM: "vscode" }, true, "linux")).toBe(24);
      expect(resolveColorDepth({ TERM_PROGRAM: "iTerm.app" }, true, "darwin")).toBe(24);
      expect(resolveColorDepth({ TERM_PROGRAM: "ghostty" }, true, "linux")).toBe(24);
      expect(resolveColorDepth({ TERM_PROGRAM: "WezTerm" }, true, "linux")).toBe(24);
    });

    it("TERM=xterm-kitty resolves to 24-bit", () => {
      const depth = resolveColorDepth({ TERM: "xterm-kitty" }, true, "linux");
      expect(depth).toBe(24);
    });

    it("TERM ending in -direct resolves to 24-bit", () => {
      const depth = resolveColorDepth({ TERM: "xterm-direct" }, true, "linux");
      expect(depth).toBe(24);
    });

    it("TERM with 256color resolves to 8-bit", () => {
      const depth = resolveColorDepth({ TERM: "xterm-256color" }, true, "linux");
      expect(depth).toBe(8);
    });

    it("explicit override wins over all env settings", () => {
      const depth = resolveColorDepth({ NO_COLOR: "1" }, false, "linux", 24);
      expect(depth).toBe(24);
    });
  });

  describe("detectCaps general heuristics", () => {
    it("detects multiplexer TMUX and STY", () => {
      const tmuxCaps = detectCaps({ TMUX: "/tmp/tmux-1000/default" }, { isTTY: true });
      expect(tmuxCaps.multiplexer).toBe("tmux");

      const screenCaps = detectCaps({ STY: "12345.pts-0.host" }, { isTTY: true });
      expect(screenCaps.multiplexer).toBe("screen");

      const noneCaps = detectCaps({}, { isTTY: true });
      expect(noneCaps.multiplexer).toBeNull();
    });

    it("detects remote SSH sessions", () => {
      const sshCaps = detectCaps(
        { SSH_CONNECTION: "192.168.1.1 22 192.168.1.2 54321" },
        { isTTY: true },
      );
      expect(sshCaps.remote).toBe(true);

      const localCaps = detectCaps({}, { isTTY: true });
      expect(localCaps.remote).toBe(false);
    });

    it("detects Windows Console variants", () => {
      const wtCaps = detectCaps({ WT_SESSION: "guid" }, { isTTY: true, platform: "win32" });
      expect(wtCaps.windowsConsole).toBe("windows-terminal");

      const vscodeCaps = detectCaps({ TERM_PROGRAM: "vscode" }, { isTTY: true, platform: "win32" });
      expect(vscodeCaps.windowsConsole).toBe("vscode");

      const conhostCaps = detectCaps({}, { isTTY: true, platform: "win32" });
      expect(conhostCaps.windowsConsole).toBe("conhost");
    });

    it("detects unicode support levels", () => {
      const asciiCaps = detectCaps({ LANG: "C" }, { isTTY: true, platform: "linux" });
      expect(asciiCaps.unicode).toBe("ascii");

      const utf8Caps = detectCaps({ LANG: "en_US.UTF-8" }, { isTTY: true, platform: "linux" });
      expect(utf8Caps.unicode).toBe("full");

      const conhostCaps = detectCaps({}, { isTTY: true, platform: "win32" });
      expect(conhostCaps.unicode).toBe("basic");
    });
  });

  describe("parseOsc11 helper", () => {
    it("parses 16-bit rgb color format", () => {
      const res = parseOsc11("\x1b]11;rgb:1e1e/2a2a/3f3f\x07");
      expect(res).toBeDefined();
      expect(res?.r).toBe(30);
      expect(res?.g).toBe(42);
      expect(res?.b).toBe(63);
      expect(res?.source).toBe("osc11");
    });

    it("parses 8-bit rgb color format", () => {
      const res = parseOsc11("\x1b]11;rgb:1e/2a/3f\x1b\\");
      expect(res).toBeDefined();
      expect(res?.r).toBe(30);
      expect(res?.g).toBe(42);
      expect(res?.b).toBe(63);
    });

    it("returns undefined for invalid format", () => {
      expect(parseOsc11("not a color")).toBeUndefined();
    });
  });

  describe("probeTerminal active queries", () => {
    it("parses simulated responses from terminal", async () => {
      const fakeInput = new EventEmitter();
      const writes: string[] = [];
      const fakeOutput = {
        write: (str: string) => {
          writes.push(str);
          // Simulate terminal replying immediately to queries
          queueMicrotask(() => {
            fakeInput.emit(
              "data",
              Buffer.from("\x1b[?1u\x1b]11;rgb:1111/2222/3333\x07\x1b[?2026;1$y\x1b[?1;2c"),
            );
          });
          return true;
        },
      };

      const caps = await probeTerminal(
        fakeInput as unknown as NodeJS.ReadableStream,
        fakeOutput as unknown as NodeJS.WritableStream,
        { COLORTERM: "truecolor" },
        { isTTY: true, timeoutMs: 50 },
      );

      expect(writes[0]).toContain("\x1b[c");
      expect(caps.kittyKeyboard).toBe(true);
      expect(caps.synchronizedOutput).toBe(true);
      expect(caps.background).toBeDefined();
      expect(caps.background?.source).toBe("osc11");
    });

    it("falls back gracefully when probe times out (no reply)", async () => {
      const fakeInput = new EventEmitter();
      const fakeOutput = { write: () => true };

      const caps = await probeTerminal(
        fakeInput as unknown as NodeJS.ReadableStream,
        fakeOutput as unknown as NodeJS.WritableStream,
        { COLORTERM: "truecolor" },
        { isTTY: true, timeoutMs: 20 },
      );

      expect(caps.isTTY).toBe(true);
      expect(caps.colorDepth).toBe(24);
      expect(caps.kittyKeyboard).toBe(false);
      expect(caps.synchronizedOutput).toBe(false);
      expect(caps.background).toBeUndefined();
    });
  });
});
