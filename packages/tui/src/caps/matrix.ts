import type { ColorDepth, TerminalCaps } from "./types.js";

export interface TerminalMatrixEntry {
  id: string;
  name: string;
  platform: "windows" | "macos" | "linux" | "cross-platform";
  tier: 1 | 2 | 3;
  colorDepth: ColorDepth;
  kittyKeyboard: boolean;
  synchronizedOutput: boolean;
  osc11Query: boolean;
  osc8Links: boolean;
  unicode: "full" | "basic" | "ascii";
  notes: string;
}

/**
 * Terminal Compatibility Matrix (M6-T04 / TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY §3)
 * Normative reference: packages/bench/terminal-matrix.md
 */
export const TERMINAL_COMPATIBILITY_MATRIX: readonly TerminalMatrixEntry[] = [
  {
    id: "windows-terminal",
    name: "Windows Terminal (>= 1.22)",
    platform: "windows",
    tier: 1,
    colorDepth: 24,
    kittyKeyboard: true,
    synchronizedOutput: true,
    osc11Query: true,
    osc8Links: true,
    unicode: "full",
    notes: "New ConPTY engine, truecolor, DEC 2026 sync, OSC 11 background probe verified.",
  },
  {
    id: "conhost",
    name: "Classic Windows Console (conhost.exe)",
    platform: "windows",
    tier: 2,
    colorDepth: 24,
    kittyKeyboard: false,
    synchronizedOutput: false,
    osc11Query: false,
    osc8Links: false,
    unicode: "basic",
    notes: "Legacy conhost on Win10/11; basic Unicode fallback, no sync output, no OSC 8.",
  },
  {
    id: "vscode",
    name: "VS Code Integrated Terminal (xterm.js)",
    platform: "cross-platform",
    tier: 1,
    colorDepth: 24,
    kittyKeyboard: true,
    synchronizedOutput: true,
    osc11Query: true,
    osc8Links: true,
    unicode: "full",
    notes: "TERM_PROGRAM=vscode; full truecolor, kitty keyboard flags, OSC 8 links.",
  },
  {
    id: "iterm2",
    name: "iTerm2",
    platform: "macos",
    tier: 1,
    colorDepth: 24,
    kittyKeyboard: true,
    synchronizedOutput: true,
    osc11Query: true,
    osc8Links: true,
    unicode: "full",
    notes: "TERM_PROGRAM=iTerm.app; truecolor, DEC 2026 sync, OSC 8 links verified.",
  },
  {
    id: "terminal-app",
    name: "macOS Terminal.app",
    platform: "macos",
    tier: 2,
    colorDepth: 8,
    kittyKeyboard: false,
    synchronizedOutput: false,
    osc11Query: false,
    osc8Links: false,
    unicode: "full",
    notes:
      "Conservative 256-color fallback, legacy keyboard encoding, no sync output. Draws rounded boxes and braille fine, so Unicode stays full.",
  },
  {
    id: "ghostty",
    name: "Ghostty",
    platform: "cross-platform",
    tier: 1,
    colorDepth: 24,
    kittyKeyboard: true,
    synchronizedOutput: true,
    osc11Query: true,
    osc8Links: true,
    unicode: "full",
    notes: "TERM_PROGRAM=ghostty; modern GPU-accelerated terminal with full capability support.",
  },
  {
    id: "kitty",
    name: "kitty",
    platform: "cross-platform",
    tier: 1,
    colorDepth: 24,
    kittyKeyboard: true,
    synchronizedOutput: true,
    osc11Query: true,
    osc8Links: true,
    unicode: "full",
    notes: "Reference implementation for Kitty Keyboard Protocol, truecolor, graphics protocol.",
  },
  {
    id: "wezterm",
    name: "WezTerm",
    platform: "cross-platform",
    tier: 1,
    colorDepth: 24,
    kittyKeyboard: true,
    synchronizedOutput: true,
    osc11Query: true,
    osc8Links: true,
    unicode: "full",
    notes: "TERM_PROGRAM=WezTerm; truecolor, kitty keyboard, synchronized output.",
  },
  {
    id: "alacritty",
    name: "Alacritty",
    platform: "cross-platform",
    tier: 1,
    colorDepth: 24,
    kittyKeyboard: true,
    synchronizedOutput: true,
    osc11Query: true,
    osc8Links: true,
    unicode: "full",
    notes: "GPU accelerated, truecolor (COLORTERM=truecolor), DEC 2026 sync.",
  },
  {
    id: "gnome-terminal",
    name: "GNOME Terminal / VTE / Konsole",
    platform: "linux",
    tier: 1,
    colorDepth: 24,
    kittyKeyboard: false,
    synchronizedOutput: true,
    osc11Query: true,
    osc8Links: true,
    unicode: "full",
    notes: "VTE-based terminal; truecolor and DEC 2026 support, standard XTerm keyboard mode.",
  },
  {
    id: "xterm",
    name: "xterm",
    platform: "cross-platform",
    tier: 2,
    colorDepth: 8,
    kittyKeyboard: false,
    synchronizedOutput: false,
    osc11Query: false,
    osc8Links: false,
    unicode: "full",
    notes: "Standard 256-color terminal (xterm-256color); fallback for basic X11 installs.",
  },
  {
    id: "tmux",
    name: "tmux / GNU screen",
    platform: "cross-platform",
    tier: 2,
    colorDepth: 8,
    kittyKeyboard: false,
    synchronizedOutput: false,
    osc11Query: false,
    osc8Links: false,
    unicode: "full",
    notes: "Multiplexer: conservative capability baseline; probes outer terminal on passthrough.",
  },
  {
    id: "dumb-ci",
    name: "Dumb Terminal / Headless CI / Pipe",
    platform: "cross-platform",
    tier: 3,
    colorDepth: 0,
    kittyKeyboard: false,
    synchronizedOutput: false,
    osc11Query: false,
    osc8Links: false,
    unicode: "ascii",
    notes: "Non-TTY or TERM=dumb: plain linear ASCII output, zero ANSI escapes.",
  },
];

/**
 * Finds matrix entry matching a given terminal identifier.
 */
export function getTerminalMatrixEntry(id: string): TerminalMatrixEntry | undefined {
  return TERMINAL_COMPATIBILITY_MATRIX.find((t) => t.id === id);
}

/**
 * Validates probed caps against expected matrix profile.
 */
export function validateTerminalCapsAgainstMatrix(
  id: string,
  caps: TerminalCaps,
): { valid: boolean; differences: string[] } {
  const expected = getTerminalMatrixEntry(id);
  if (!expected) {
    return { valid: false, differences: [`Unknown terminal identifier: ${id}`] };
  }

  const differences: string[] = [];
  if (caps.colorDepth < expected.colorDepth) {
    differences.push(
      `Color depth degraded: expected ${expected.colorDepth}-bit, got ${caps.colorDepth}-bit`,
    );
  }
  if (expected.synchronizedOutput && !caps.synchronizedOutput) {
    differences.push("Synchronized output (DEC 2026) not detected");
  }
  if (expected.kittyKeyboard && !caps.kittyKeyboard) {
    differences.push("Kitty keyboard protocol support not detected");
  }
  if (expected.osc8Links && !caps.hyperlinks) {
    differences.push("OSC 8 hyperlinks not detected");
  }
  if (expected.unicode !== caps.unicode) {
    differences.push(`Unicode level differs: expected ${expected.unicode}, got ${caps.unicode}`);
  }

  return {
    valid: differences.length === 0,
    differences,
  };
}

/**
 * Names the matrix profile that best describes the terminal the caps were
 * detected for (undefined when nothing fits), so tools like `rylow doctor`
 * can say "Windows Terminal" instead of listing flags.
 */
export function identifyTerminal(
  caps: TerminalCaps,
  env: NodeJS.ProcessEnv = process.env,
): TerminalMatrixEntry | undefined {
  const program = env.TERM_PROGRAM ?? caps.terminal.name;
  const term = env.TERM;
  let id: string | undefined;
  if (!caps.isTTY || term === "dumb") id = "dumb-ci";
  else if (caps.multiplexer) id = "tmux";
  else if (env.WT_SESSION || caps.windowsConsole === "windows-terminal") id = "windows-terminal";
  else if (program === "vscode") id = "vscode";
  else if (program === "iTerm.app") id = "iterm2";
  else if (program === "Apple_Terminal") id = "terminal-app";
  else if (program === "ghostty" || term === "xterm-ghostty") id = "ghostty";
  else if (term === "xterm-kitty") id = "kitty";
  else if (program === "WezTerm") id = "wezterm";
  else if (term === "alacritty") id = "alacritty";
  else if (env.VTE_VERSION || env.KONSOLE_VERSION) id = "gnome-terminal";
  else if (caps.windowsConsole === "conhost") id = "conhost";
  else if (term?.startsWith("xterm")) id = "xterm";
  return id ? getTerminalMatrixEntry(id) : undefined;
}
