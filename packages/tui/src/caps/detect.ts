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

  // 2. FORCE_COLOR convention
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "") {
    const val = env.FORCE_COLOR.toLowerCase();
    if (val === "0" || val === "false") return 0;
    if (val === "1" || val === "true") return 4;
    if (val === "2") return 8;
    if (val === "3") return 24;
    return 4;
  }

  // Non-TTY default (when FORCE_COLOR is absent)
  if (!isTTY) {
    return 0;
  }

  // TERM=dumb disables colors
  if (env.TERM === "dumb") {
    return 0;
  }

  // 3. COLORTERM=truecolor or 24bit
  if (env.COLORTERM === "truecolor" || env.COLORTERM === "24bit") {
    return 24;
  }

  // 4. Windows Terminal session
  if (env.WT_SESSION) {
    return 24;
  }

  // 5. TERM_PROGRAM allowlist for truecolor
  const termProgram = env.TERM_PROGRAM;
  if (
    termProgram === "iTerm.app" ||
    termProgram === "WezTerm" ||
    termProgram === "ghostty" ||
    termProgram === "vscode"
  ) {
    return 24;
  }

  // 5b. Terminal names indicating truecolor
  if (env.TERM === "xterm-kitty" || env.TERM?.endsWith("-direct")) {
    return 24;
  }

  // 6. 256 colors
  if (env.TERM && /256color/i.test(env.TERM)) {
    return 8;
  }

  // 7. Windows console fallback
  if (platform === "win32") {
    return 24;
  }

  // 8. Baseline fallback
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

  // Known terminals with synchronized output or kitty keyboard
  const isKitty = env.TERM === "xterm-kitty" || terminalName === "ghostty";
  const synchronizedOutput = Boolean(
    env.WT_SESSION ||
      terminalName === "iTerm.app" ||
      terminalName === "ghostty" ||
      env.TERM === "xterm-kitty",
  );

  return {
    isTTY,
    colorDepth,
    kittyKeyboard: isKitty,
    synchronizedOutput,
    // Paste protection does not depend on color: NO_COLOR must not turn it off.
    bracketedPaste: isTTY,
    hyperlinks:
      colorDepth > 0 &&
      !env.NO_COLOR &&
      Boolean(
        env.WT_SESSION ||
          terminalName === "iTerm.app" ||
          terminalName === "vscode" ||
          terminalName === "ghostty",
      ),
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
