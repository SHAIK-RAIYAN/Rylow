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
  /**
   * The open block: the message that is still streaming. Fullscreen draws it right after the
   * committed history (part of the scrolling chat, laid out again on every frame, so only
   * this block is re-wrapped per delta). Inline and plain output show it at the top of the
   * live region.
   */
  open?: Line[] | undefined;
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
  /** Fullscreen: capture the mouse so the wheel scrolls the chat (default true; ui.mouse=false turns it off). */
  mouse?: boolean | undefined;
  /** Environment used to pick a renderer (default process.env); TERM=dumb gets the plain renderer. */
  env?: NodeJS.ProcessEnv | undefined;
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
  restoreTerminalSync?(reason?: "exit" | "crash" | "suspend"): void;
  setTheme?(theme: string | Theme): void;
  /**
   * Largest useful Frame.scrollOffset for the last rendered frame (chat rows
   * above the visible viewport). 0 outside fullscreen or before the first render.
   */
  getMaxScroll?(): number;
  /**
   * Scroll offset (chat rows above the bottom) the last frame was drawn at. While the view is
   * scrolled up the renderer keeps the same content on top as history grows or reflows, so this
   * can differ from the Frame.scrollOffset that was passed in; callers mirror it back.
   */
  getScrollOffset?(): number;
  /**
   * One line printed after the transcript when fullscreen is left (for
   * example a resume hint). Null clears it. Plain text; it is sanitized.
   */
  setFinalLine?(text: string | null): void;
  /** Called once when stdin ends (EOF, closed pipe) after pending input was flushed. */
  onEof?(cb: () => void): () => void;
}

/**
 * The frame with its open block moved to the top of the live region (inline and plain
 * output, which have no scrolling chat area). The cursor row follows.
 */
export function openIntoLive(frame: Frame): Frame {
  const open = frame.open;
  if (!open || open.length === 0) return frame;
  return {
    ...frame,
    open: undefined,
    live: [...open, ...frame.live],
    cursor: frame.cursor ? { ...frame.cursor, row: frame.cursor.row + open.length } : frame.cursor,
  };
}
