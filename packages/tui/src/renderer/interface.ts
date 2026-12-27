import type { Theme } from "../theme/tokens.js";
export interface StyledSpan {
  text: string;
  style?: string | undefined;
}

export type Line = StyledSpan[];

export interface Frame {
  /** Lines that become permanent scrollback (append-only, never redrawn) */
  committed: Line[];
  /** The "live" region at the bottom: streaming message, tool cards, composer, statusline */
  live: Line[];
  cursor?: { row: number; col: number } | null | undefined;
  /** Visual lines scrolled up from the bottom of the chat viewport in fullscreen mode. */
  scrollOffset?: number | undefined;
}

export interface RendererCaps {
  synchronizedOutput: boolean;
  kittyKeyboard: boolean;
  bracketedPaste: boolean;
  hyperlinks: boolean;
  colorDepth: 0 | 4 | 8 | 24;
  unicode: "full" | "basic" | "ascii";
}

export type KeyName =
  | "enter"
  | "escape"
  | "backspace"
  | "delete"
  | "tab"
  | "up"
  | "down"
  | "left"
  | "right"
  | "pageup"
  | "pagedown"
  | "home"
  | "end"
  | "insert"
  | "char";

export type InputEvent =
  | {
      type: "key";
      key: KeyName;
      ctrl: boolean;
      alt: boolean;
      shift: boolean;
      meta: boolean;
      text?: string | undefined;
      kind: "press" | "repeat" | "release";
    }
  | { type: "paste"; text: string }
  | { type: "mouse"; x: number; y: number; button: number; action: "down" | "up" | "wheel" }
  | { type: "focus"; focused: boolean };

export interface RendererOptions {
  stdout?: NodeJS.WritableStream | undefined;
  stdin?: NodeJS.ReadableStream | undefined;
  cols?: number | undefined;
  rows?: number | undefined;
  theme?: string | Theme | undefined;
  screenReader?: boolean | undefined;
  reducedMotion?: boolean | undefined;
  /** Fullscreen only: capture mouse events (wheel scrolling). Default true. */
  mouse?: boolean | undefined;
}

export interface Renderer {
  readonly caps: RendererCaps;
  readonly size: { cols: number; rows: number };
  start(opts?: { mode: "inline" | "fullscreen" }): Promise<void>;
  render(frame: Frame): void;
  enterOverlay(id: string): void;
  exitOverlay(id: string): void;
  onResize(cb: (size: { cols: number; rows: number }) => void): () => void;
  onInput(cb: (ev: InputEvent) => void): () => void;
  stop(reason?: "exit" | "crash" | "suspend"): Promise<void>;
  /** Synchronously restores terminal modes (raw mode, cursor, protocols); idempotent. */
  restoreTerminalSync?(): void;
  /** Most lines the chat can scroll up, as of the last render. */
  getMaxScroll?(): number;
  setTheme?(theme: string | Theme): void;
}
