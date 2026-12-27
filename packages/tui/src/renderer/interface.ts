import type { BackgroundColor, ProbeResult } from "../caps/types.js";
import type { Theme } from "../theme/tokens.js";
export interface StyledSpan {
  text: string;
  style?: string | undefined;
  /**
   * Makes the span an OSC 8 hyperlink to this URL. Set only when the terminal
   * supports hyperlinks (`RendererCaps.hyperlinks`); other terminals never see it.
   */
  link?: string | undefined;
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
  /**
   * A full-screen view (such as /settings) that replaces the chat and the live region while it
   * is set. Fullscreen draws these rows over the whole screen and keeps the history layout and
   * scroll position untouched; inline and plain output show them as the live region.
   */
  screen?: { lines: Line[]; cursor?: { row: number; col: number } | null | undefined } | undefined;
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
      /** Decoded from a kitty `CSI u` report: the terminal reports key events for this key. */
      kitty?: boolean | undefined;
    }
  | { type: "paste"; text: string }
  | { type: "mouse"; x: number; y: number; button: number; action: "down" | "up" | "wheel" }
  | { type: "focus"; focused: boolean };

export type ScreenMode = "fullscreen" | "inline";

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
  /**
   * Run the one-shot, non-blocking capability probe after start (needs stdin
   * on a TTY). Replies upgrade the caps later and never reach the input.
   */
  probe?: boolean | undefined;
  /**
   * Called with the terminal background when the probe reports it; returns the
   * theme to switch to (for the "auto" theme), or undefined to keep the current one.
   */
  themeForBackground?: ((bg: BackgroundColor) => Theme | undefined) | undefined;
  /**
   * Fullscreen (alternate screen, default) or inline (the terminal's own
   * scrollback). Used by start() when it is called without a mode.
   */
  screen?: ScreenMode | undefined;
  /**
   * Fullscreen only: fill every cell of the screen with the theme's background
   * (bg and bg.panel tokens) and put the terminal back on exit. Off keeps the
   * terminal's own background. Can be changed later with setPaintBackground.
   */
  paintBackground?: boolean | undefined;
  /**
   * Also set the terminal's own default background (OSC 11) to the theme's while
   * running; OSC 111 restores it on exit. Opt-in (ui.terminalBackground).
   */
  terminalBackground?: boolean | undefined;
  /** Ask the terminal for focus events (?1004) so notify() can tell when it is unfocused. */
  focusEvents?: boolean | undefined;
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
   * Asks the terminal to report every key with its press, repeat and release (kitty keyboard
   * protocol flags 1|2|8|16) while `on`; off restores what was set before. Returns false when
   * the terminal has no kitty keyboard support (the caller falls back to key-repeat timing).
   */
  setKeyReports?(on: boolean): boolean;
  /** Turns background painting (fullscreen) on or off at run time; repaints the screen. */
  setPaintBackground?(on: boolean): void;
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
  /** What the startup probe learned (undefined until it ends, or when it never ran). */
  getProbeResult?(): ProbeResult | undefined;
  /** Called once when the probe ends (reply or timeout); not called when it never runs. */
  onProbe?(cb: (result: ProbeResult) => void): () => void;
  /**
   * Whether the terminal has focus. True until a focus-out event arrives, and
   * always true where focus events are not available.
   */
  isFocused?(): boolean;
  /** True while stdout is backed up and frames are being held (the animation clock waits). */
  isBackpressured?(): boolean;
  /**
   * Asks for attention while the terminal is unfocused: OSC 9 where the
   * terminal supports it, otherwise the bell. Does nothing while focused.
   * The text is sanitized and kept to one short line.
   */
  notify?(text: string): void;
  /** Called once when stdin ends (EOF, closed pipe) after pending input was flushed. */
  onEof?(cb: () => void): () => void;
}

/**
 * The frame with its open block moved to the top of the live region (inline and plain
 * output, which have no scrolling chat area). The cursor row follows.
 */
export function openIntoLive(frame: Frame): Frame {
  if (frame.screen) {
    return {
      ...frame,
      open: undefined,
      live: frame.screen.lines,
      cursor: frame.screen.cursor ?? null,
    };
  }
  const open = frame.open;
  if (!open || open.length === 0) return frame;
  return {
    ...frame,
    open: undefined,
    live: [...open, ...frame.live],
    cursor: frame.cursor ? { ...frame.cursor, row: frame.cursor.row + open.length } : frame.cursor,
  };
}
