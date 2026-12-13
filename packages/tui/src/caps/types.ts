export type ColorDepth = 0 | 4 | 8 | 24;

export interface BackgroundColor {
  r: number;
  g: number;
  b: number;
  source: "osc11" | "COLORFGBG" | "setting" | "unknown";
}

export interface TerminalCaps {
  isTTY: boolean;
  colorDepth: ColorDepth;
  background?: BackgroundColor | undefined;
  kittyKeyboard: boolean;
  synchronizedOutput: boolean;
  bracketedPaste: boolean;
  hyperlinks: boolean;
  unicode: "full" | "basic" | "ascii";
  multiplexer: "tmux" | "screen" | null;
  remote: boolean;
  terminal: {
    name?: string | undefined;
    version?: string | undefined;
    source: "XTVERSION" | "TERM_PROGRAM" | "env" | "unknown";
  };
  windowsConsole?: "windows-terminal" | "conhost" | "vscode" | "other" | undefined;
}

export interface CapsDetectOptions {
  isTTY?: boolean | undefined;
  platform?: string | undefined;
  overrideColorDepth?: ColorDepth | undefined;
  /** Draw with ASCII only (--ascii, ui.ascii), whatever the locale says. */
  forceAscii?: boolean | undefined;
}

export interface ProbeOptions extends CapsDetectOptions {
  timeoutMs?: number | undefined;
  skipProbe?: boolean | undefined;
}
