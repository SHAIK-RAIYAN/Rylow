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
  /** DECRQM ?2027 answered yes (probe only). */
  graphemeClusters?: boolean | undefined;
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

/** What the startup probe learned. A field is undefined when the terminal did not answer for it. */
export interface ProbeResult {
  /** DECRQM ?2026 (synchronized output). */
  synchronizedOutput?: boolean | undefined;
  /** DECRQM ?2027 (grapheme cluster mode). */
  graphemeClusters?: boolean | undefined;
  /** `CSI ? u` was answered: the kitty keyboard protocol exists. */
  kittyKeyboard?: boolean | undefined;
  /** XTVERSION. */
  terminal?: { name: string; version?: string | undefined } | undefined;
  /** OSC 11. */
  background?: BackgroundColor | undefined;
  /** The DA1 sentinel arrived, so no more replies were pending. */
  complete: boolean;
  /** The time limit ended the probe before DA1 arrived. */
  timedOut: boolean;
}
