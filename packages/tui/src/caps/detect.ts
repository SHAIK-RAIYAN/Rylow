import process from "node:process";
import type { CapsDetectOptions, ColorDepth, TerminalCaps } from "./types.js";

/**
 * Resolves color depth according to §2 of TERMINAL_COMPATIBILITY_AND_ACCESSIBILITY.md
 */
export function resolveColorDepth(
  env: NodeJS.ProcessEnv,
  isTTY: boolean,
  platform: string,
  overrideColorDepth?: ColorDepth | undefined,
): ColorDepth {
  // Explicit setting override
  if (overrideColorDepth !== undefined) {
    return overrideColorDepth;
  }

  // 1. NO_COLOR convention: if set and non-empty, color is disabled (0)
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") {
    return 0;
  }

  // 2. FORCE_COLOR convention: 0/false forces color off; any other value is a
  //    floor, so a truecolor terminal is not capped at 16 colors by FORCE_COLOR=1.
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "") {
    const val = env.FORCE_COLOR.toLowerCase();
    if (val === "0" || val === "false") return 0;
    const forced: ColorDepth = val === "2" ? 8 : val === "3" ? 24 : 4;
    return Math.max(forced, terminalColorDepth(env, platform)) as ColorDepth;
  }

  // Non-TTY default (when FORCE_COLOR is absent)
  if (!isTTY) {
    return 0;
  }

  return terminalColorDepth(env, platform);
}

/** Color depth the terminal named by the environment supports (ignores NO_COLOR, FORCE_COLOR and TTY-ness). */
function terminalColorDepth(env: NodeJS.ProcessEnv, platform: string): ColorDepth {
  // TERM=dumb disables colors
  if (env.TERM === "dumb") {
    return 0;
  }

  // COLORTERM=truecolor or 24bit
  if (env.COLORTERM === "truecolor" || env.COLORTERM === "24bit") {
    return 24;
  }

  // Windows Terminal session
  if (env.WT_SESSION) {
    return 24;
  }

  // TERM_PROGRAM allowlist for truecolor
  const termProgram = env.TERM_PROGRAM;
  if (
    termProgram === "iTerm.app" ||
    termProgram === "WezTerm" ||
    termProgram === "ghostty" ||
    termProgram === "vscode"
  ) {
    return 24;
  }

  // Terminal names indicating truecolor
  if (env.TERM === "xterm-kitty" || env.TERM?.endsWith("-direct")) {
    return 24;
  }

  // 256 colors
  if (env.TERM && /256color/i.test(env.TERM)) {
    return 8;
  }

  // Windows console fallback
  if (platform === "win32") {
    return 24;
  }

  // Baseline fallback
  return 4;
}

/**
 * Resolves unicode support level
 */
export function resolveUnicode(
  env: NodeJS.ProcessEnv,
  platform: string,
  windowsConsole?: "windows-terminal" | "conhost" | "vscode" | "other" | undefined,
): "full" | "basic" | "ascii" {
  // A dumb terminal draws no box characters, whatever the locale says.
  if (env.TERM === "dumb") {
    return "ascii";
  }

  if (windowsConsole === "conhost") {
    return "basic";
  }

  const lang = env.LC_ALL ?? env.LC_CTYPE ?? env.LANG;
  if (lang && !/utf-?8/i.test(lang) && platform !== "win32") {
    return "ascii";
  }

  return "full";
}

/**
 * Detects terminal capabilities from environment variables and process state
 */
export function detectCaps(
  env: NodeJS.ProcessEnv = process.env,
  options: CapsDetectOptions = {},
): TerminalCaps {
  const platform = options.platform ?? process.platform;
  const isTTY = options.isTTY ?? Boolean(process.stdout?.isTTY);

  // Multiplexer detection
  const multiplexer = env.TMUX ? "tmux" : env.STY ? "screen" : null;

  // Remote / SSH detection
  const remote = Boolean(env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY);

  // Windows Console detection
  let windowsConsole: "windows-terminal" | "conhost" | "vscode" | "other" | undefined;
  if (platform === "win32") {
    if (env.WT_SESSION) {
      windowsConsole = "windows-terminal";
    } else if (env.TERM_PROGRAM === "vscode") {
      windowsConsole = "vscode";
    } else if (
      env.TERM_PROGRAM ||
      env.ConEmuANSI === "ON" ||
      (env.TERM && env.TERM !== "dumb" && env.TERM !== "")
    ) {
      // WezTerm, Alacritty, ConEmu, mintty (Git Bash) and the like: modern terminals.
      windowsConsole = "other";
    } else if (isTTY) {
      windowsConsole = "conhost";
    } else {
      windowsConsole = "other";
    }
  }

  // Color depth
  const colorDepth = resolveColorDepth(env, isTTY, platform, options.overrideColorDepth);

  // Unicode support
  const unicode = options.forceAscii ? "ascii" : resolveUnicode(env, platform, windowsConsole);

  // Terminal identity
  let terminalName = env.TERM_PROGRAM;
  const terminalVersion = env.TERM_PROGRAM_VERSION;
  let source: "XTVERSION" | "TERM_PROGRAM" | "env" | "unknown" = "unknown";

  if (terminalName) {
    source = "TERM_PROGRAM";
  } else if (env.TERM) {
    terminalName = env.TERM;
    source = "env";
  }

  // Known terminals (kept in step with TERMINAL_COMPATIBILITY_MATRIX). A
  // multiplexer sits between us and the real terminal, so it gets the
  // conservative baseline; probing can still raise it.
  const program = env.TERM_PROGRAM;
  const term = env.TERM;
  const vte = Number.parseInt(env.VTE_VERSION ?? "", 10) || 0;
  const direct = multiplexer === null;
  const kittyKeyboard =
    direct &&
    Boolean(
      env.WT_SESSION ||
        program === "iTerm.app" ||
        program === "vscode" ||
        program === "WezTerm" ||
        program === "ghostty" ||
        term === "xterm-kitty" ||
        term === "xterm-ghostty" ||
        term === "alacritty",
    );
  const synchronizedOutput =
    direct &&
    Boolean(
      env.WT_SESSION ||
        program === "iTerm.app" ||
        program === "vscode" ||
        program === "WezTerm" ||
        program === "ghostty" ||
        term === "xterm-kitty" ||
        term === "xterm-ghostty" ||
        term === "alacritty" ||
        vte >= 7800,
    );
  // OSC 8 is not color: it depends on the terminal (and a TTY), never on NO_COLOR.
  const hyperlinks =
    isTTY &&
    direct &&
    Boolean(
      env.WT_SESSION ||
        program === "iTerm.app" ||
        program === "vscode" ||
        program === "WezTerm" ||
        program === "ghostty" ||
        term === "xterm-kitty" ||
        term === "xterm-ghostty" ||
        term === "alacritty" ||
        vte >= 5000,
    );

  return {
    isTTY,
    colorDepth,
    kittyKeyboard,
    synchronizedOutput,
    // Paste protection does not depend on color: NO_COLOR must not turn it off.
    bracketedPaste: isTTY,
    hyperlinks,
    unicode,
    multiplexer,
    remote,
    terminal: {
      name: terminalName,
      version: terminalVersion,
      source,
    },
    windowsConsole,
  };
}
