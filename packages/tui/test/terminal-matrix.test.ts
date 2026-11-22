import { describe, expect, it } from "vitest";
import {
  getTerminalMatrixEntry,
  resolveColorDepth,
  resolveUnicode,
  TERMINAL_COMPATIBILITY_MATRIX,
  validateTerminalCapsAgainstMatrix,
} from "../src/caps/index.js";
import { toAscii } from "../src/theme/ascii.js";

describe("Terminal Compatibility Matrix & Fallbacks (M6-T04)", () => {
  it("defines comprehensive profiles for all 13 supported terminal environments", () => {
    expect(TERMINAL_COMPATIBILITY_MATRIX.length).toBeGreaterThanOrEqual(13);

    const ids = TERMINAL_COMPATIBILITY_MATRIX.map((t) => t.id);
    expect(ids).toContain("windows-terminal");
    expect(ids).toContain("conhost");
    expect(ids).toContain("vscode");
    expect(ids).toContain("iterm2");
    expect(ids).toContain("terminal-app");
    expect(ids).toContain("ghostty");
    expect(ids).toContain("kitty");
    expect(ids).toContain("wezterm");
    expect(ids).toContain("alacritty");
    expect(ids).toContain("gnome-terminal");
    expect(ids).toContain("xterm");
    expect(ids).toContain("tmux");
    expect(ids).toContain("dumb-ci");
  });

  it("resolves color depth accurately across modern and legacy terminal environments", () => {
    // Windows Terminal
    expect(resolveColorDepth({ WT_SESSION: "1" }, true, "win32")).toBe(24);

    // VS Code integrated
    expect(resolveColorDepth({ TERM_PROGRAM: "vscode" }, true, "linux")).toBe(24);

    // iTerm2
    expect(resolveColorDepth({ TERM_PROGRAM: "iTerm.app" }, true, "darwin")).toBe(24);

    // Kitty
    expect(resolveColorDepth({ TERM: "xterm-kitty" }, true, "linux")).toBe(24);

    // Standard 256color
    expect(resolveColorDepth({ TERM: "xterm-256color" }, true, "linux")).toBe(8);

    // NO_COLOR convention
    expect(
      resolveColorDepth({ NO_COLOR: "1", COLORTERM: "truecolor", WT_SESSION: "1" }, true, "win32"),
    ).toBe(0);

    // TERM=dumb
    expect(resolveColorDepth({ TERM: "dumb" }, true, "linux")).toBe(0);

    // Non-TTY
    expect(resolveColorDepth({ TERM: "xterm-256color" }, false, "linux")).toBe(0);
  });

  it("resolves Unicode levels with basic fallback for conhost", () => {
    expect(resolveUnicode({}, "win32", "conhost")).toBe("basic");
    expect(resolveUnicode({ LANG: "en_US.UTF-8" }, "linux")).toBe("full");
    expect(resolveUnicode({ LANG: "C" }, "linux")).toBe("ascii");
  });

  it("degrades Unicode box drawing and status glyphs to ASCII cleanly", () => {
    const box = "┌───┬───┐\n│ A │ B │\n└───┴───┘\n✓ Passed\n✗ Failed\n● Active";
    const ascii = toAscii(box);

    expect(ascii).toContain("+---+---+");
    expect(ascii).toContain("| A | B |");
    expect(ascii).toContain("[v] Passed");
    expect(ascii).toContain("[x] Failed");
    expect(ascii).toContain("* Active");
    // Ensure no multi-byte unicode box characters remain
    expect(ascii).not.toContain("┌");
    expect(ascii).not.toContain("│");
    expect(ascii).not.toContain("✓");
  });

  it("validates terminal caps against expected matrix profiles", () => {
    const wtEntry = getTerminalMatrixEntry("windows-terminal");
    expect(wtEntry).toBeDefined();

    const goodCaps = {
      isTTY: true,
      colorDepth: 24 as const,
      kittyKeyboard: true,
      synchronizedOutput: true,
      bracketedPaste: true,
      hyperlinks: true,
      unicode: "full" as const,
      multiplexer: null,
      remote: false,
      terminal: { name: "Windows Terminal", source: "TERM_PROGRAM" as const },
      windowsConsole: "windows-terminal" as const,
    };

    const validResult = validateTerminalCapsAgainstMatrix("windows-terminal", goodCaps);
    expect(validResult.valid).toBe(true);
    expect(validResult.differences).toHaveLength(0);

    const degradedCaps = {
      ...goodCaps,
      colorDepth: 4 as const,
      synchronizedOutput: false,
    };
    const degradedResult = validateTerminalCapsAgainstMatrix("windows-terminal", degradedCaps);
    expect(degradedResult.valid).toBe(false);
    expect(degradedResult.differences.length).toBeGreaterThanOrEqual(2);
  });
});
