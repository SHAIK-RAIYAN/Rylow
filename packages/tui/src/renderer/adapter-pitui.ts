import process from "node:process";
import type { TerminalCaps } from "../caps/types.js";
import { wrapRuns } from "../components/markdown.js";
import { lineWidth, splitLineOnNewlines, truncateLine } from "../components/utils.js";
import { lineToAscii } from "../theme/ascii.js";
import { ThemeResolver } from "../theme/resolver.js";
import type { Theme } from "../theme/tokens.js";
import { InputDecoder } from "./input.js";
import type {
  Frame,
  InputEvent,
  Line,
  Renderer,
  RendererCaps,
  RendererOptions,
} from "./interface.js";

/** Resize events closer together than this produce one redraw. */
const RESIZE_DEBOUNCE_MS = 30;

/** Kitty keyboard protocol push (flag 1) + xterm modifyOtherKeys level 2. */
const KEYBOARD_ENHANCE = "\x1b[>1u\x1b[>4;2m";
/** Kitty keyboard protocol pop + modifyOtherKeys off. */
const KEYBOARD_RESTORE = "\x1b[<u\x1b[>4;0m";

/**
 * PiTuiRenderer: High-performance inline differential terminal renderer
 * Uses append-only committed scrollback and DEC 2026 synchronized output
 */
export class PiTuiRenderer implements Renderer {
  readonly caps: RendererCaps;
  readonly size: { cols: number; rows: number };
  private stdout: NodeJS.WritableStream;
  private stdin?: NodeJS.ReadableStream | undefined;
  private inputHandler?: ((chunk: Buffer | string) => void) | undefined;
  /** One decoder for the whole session: pastes and escape sequences span chunks. */
  private decoder?: InputDecoder | undefined;
  private resolver: ThemeResolver;
  private lastLiveLines: string[] = [];
  private lastScreenLines: string[] = [];
  private mode: "inline" | "fullscreen" = "inline";
  /** Live row the hardware cursor is parked on (-1: no live region). */
  private lastCursorRow = -1;
  /** Column of the parked cursor, or -1 when unknown (e.g. after a redraw with no cursor). */
  private lastCursorCol = -1;
  private cursorVisible = false;
  /** Set by a resize: the terminal reflowed the screen, so repaint it. */
  private resizedSinceRender = false;
  private resizeTimer?: ReturnType<typeof setTimeout> | undefined;
  private committedRenderedCount = 0;
  private isStarted = false;
  private mouseCapture = true;
  private lastMaxScroll = 0;
  private resizeListeners = new Set<(size: { cols: number; rows: number }) => void>();
  private inputListeners = new Set<(ev: InputEvent) => void>();
  private resizeHandler?: (() => void) | undefined;
  private sigwinchHandler?: (() => void) | undefined;

  constructor(caps: TerminalCaps, options: RendererOptions = {}) {
    this.caps = {
      synchronizedOutput: caps.synchronizedOutput,
      kittyKeyboard: caps.kittyKeyboard,
      bracketedPaste: caps.bracketedPaste,
      hyperlinks: caps.hyperlinks,
      colorDepth: caps.colorDepth,
      unicode: caps.unicode,
    };
    this.stdout = options.stdout ?? process.stdout;
    this.stdin = options.stdin;
    this.mouseCapture = options.mouse !== false;
    this.resolver = new ThemeResolver({
      theme: options.theme,
      colorDepth: this.caps.colorDepth,
      unicode: this.caps.unicode,
    });
    this.size = {
      cols: options.cols ?? (process.stdout?.columns || 80),
      rows: options.rows ?? (process.stdout?.rows || 24),
    };
  }

  getResolver(): ThemeResolver {
    return this.resolver;
  }

  setTheme(theme: string | Theme): void {
    this.resolver.setTheme(theme);
  }

  dispatchInput(ev: InputEvent): void {
    for (const listener of this.inputListeners) {
      try {
        listener(ev);
      } catch {
        // ignore listener errors
      }
    }
  }

  async start(opts: { mode: "inline" | "fullscreen" } = { mode: "inline" }): Promise<void> {
    if (this.isStarted) return;
    this.isStarted = true;
    this.mode = opts.mode;
    this.lastLiveLines = [];
    this.lastScreenLines = [];
    this.lastCursorRow = -1;
    this.lastCursorCol = -1;
    this.cursorVisible = false;
    this.committedRenderedCount = 0;

    // Terminal mode setups
    let setupSeq = this.mode === "fullscreen" ? "\x1b[?1049h\x1b[H\x1b[2J\x1b[?25l" : "\x1b[?25l";
    if (this.mode === "fullscreen" && this.mouseCapture) setupSeq += "\x1b[?1000h\x1b[?1006h";
    if (this.caps.bracketedPaste) {
      setupSeq += "\x1b[?2004h"; // Enable bracketed paste
    }
    // Ask for distinguishable modified keys (Shift+Enter, Ctrl+letters) on
    // every TTY: kitty keyboard protocol flag 1 (push) and xterm
    // modifyOtherKeys 2. Terminals without support ignore both.
    setupSeq += KEYBOARD_ENHANCE;
    this.write(setupSeq);

    // Wire stdin if available with raw mode
    if (this.stdin) {
      if (
        typeof (this.stdin as unknown as { setRawMode?: (mode: boolean) => void }).setRawMode ===
        "function"
      ) {
        try {
          (this.stdin as unknown as { setRawMode: (mode: boolean) => void }).setRawMode(true);
        } catch {
          // ignore error if not a TTY
        }
      }
      if (typeof (this.stdin as unknown as { resume?: () => void }).resume === "function") {
        try {
          (this.stdin as unknown as { resume: () => void }).resume();
        } catch {
          // ignore
        }
      }
      if (
        typeof (this.stdin as unknown as { setEncoding?: (enc: string) => void }).setEncoding ===
        "function"
      ) {
        try {
          (this.stdin as unknown as { setEncoding: (enc: string) => void }).setEncoding("utf8");
        } catch {
          // ignore
        }
      }

      const decoder = new InputDecoder({
        onTimeout: (events) => {
          for (const ev of events) this.dispatchInput(ev);
        },
      });
      this.decoder = decoder;
      this.inputHandler = (chunk: Buffer | string) => {
        for (const ev of decoder.feed(chunk)) {
          this.dispatchInput(ev);
        }
      };
      this.stdin.on("data", this.inputHandler);
    }

    // Attach resize listeners
    const handleResize = () => {
      const cols =
        (this.stdout as unknown as { columns?: number })?.columns ??
        (process.stdout?.columns || 80);
      const rows =
        (this.stdout as unknown as { rows?: number })?.rows ?? (process.stdout?.rows || 24);
      // The size is taken at once so any render uses the real width; listeners
      // (which re-render) are debounced so a drag-resize redraws once.
      this.size.cols = cols;
      this.size.rows = rows;
      this.resizedSinceRender = true;
      if (this.resizeTimer) clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => {
        this.resizeTimer = undefined;
        for (const listener of this.resizeListeners) {
          try {
            listener({ cols: this.size.cols, rows: this.size.rows });
          } catch {
            // ignore listener errors
          }
        }
      }, RESIZE_DEBOUNCE_MS);
    };

    if (
      this.stdout &&
      typeof (this.stdout as unknown as { on?: (evt: string, cb: () => void) => void }).on ===
        "function"
    ) {
      this.resizeHandler = handleResize;
      (this.stdout as unknown as { on: (evt: string, cb: () => void) => void }).on(
        "resize",
        this.resizeHandler,
      );
    }
    if (process.platform !== "win32") {
      this.sigwinchHandler = handleResize;
      process.on("SIGWINCH", this.sigwinchHandler);
    }
  }

  render(frame: Frame): void {
    if (!this.isStarted) return;

    if (this.mode === "fullscreen") {
      this.renderFullscreen(frame);
      return;
    }

    const { lines: liveLines, cursor } = this.prepareLive(frame);
    const newLiveLines = liveLines.map((line) => this.formatRow(line));
    // The committed array was replaced by a shorter one (e.g. a reset): start over.
    if (frame.committed.length < this.committedRenderedCount) this.committedRenderedCount = 0;
    const newCommittedLines = frame.committed.slice(this.committedRenderedCount);
    const cursorRow = cursor ? cursor.row : newLiveLines.length - 1;

    const liveChanged =
      newLiveLines.length !== this.lastLiveLines.length ||
      newLiveLines.some((line, i) => line !== this.lastLiveLines[i]);
    if (newCommittedLines.length === 0 && !liveChanged && !this.resizedSinceRender) {
      // Same lines: only the cursor may have moved, so only move the cursor.
      const col = cursor ? cursor.col : this.lastCursorCol;
      const visible = cursor !== null;
      let seq = "";
      const rowDelta = cursorRow - this.lastCursorRow;
      if (rowDelta > 0) seq += `\x1b[${rowDelta}B`;
      if (rowDelta < 0) seq += `\x1b[${-rowDelta}A`;
      if (visible && (rowDelta !== 0 || col !== this.lastCursorCol)) seq += `\x1b[${col + 1}G`;
      if (visible !== this.cursorVisible) seq += visible ? "\x1b[?25h" : "\x1b[?25l";
      this.lastCursorRow = cursorRow;
      this.lastCursorCol = col;
      this.cursorVisible = visible;
      if (seq) this.write(this.wrapSync(seq));
      return;
    }

    let buffer: string;
    if (this.resizedSinceRender) {
      // The terminal reflowed the old rows, and terminals disagree on where
      // the cursor lands after a reflow (xterm.js keeps its distance from the
      // bottom, Windows Terminal and VTE keep it on its cell), so counting
      // rows back up cannot be exact everywhere. Repaint the visible screen
      // instead: clear it, reprint the committed lines that fit, then the
      // live region.
      this.resizedSinceRender = false;
      buffer = `\x1b[H\x1b[2J${this.committedTail(frame.committed, this.size.rows - newLiveLines.length)}`;
    } else {
      // 1. Go to the first row of the previous live region and clear
      //    everything from there down. The cursor is always parked on a known
      //    live row, so this is one exact move; never move down and back up.
      buffer = `${this.moveToLiveTop()}\x1b[0J`;
      // 2. Newly committed lines become permanent scrollback above the live
      //    region. They may wrap; they are never redrawn.
      for (const line of newCommittedLines) buffer += this.committedRows(line);
    }
    this.committedRenderedCount = frame.committed.length;

    // 3. Draw the live region with autowrap off (every row is already clipped
    //    to cols - 1, this is a second safety net). The cursor ends on its last row.
    if (newLiveLines.length > 0) buffer += `\x1b[?7l${newLiveLines.join("\r\n")}\x1b[?7h`;

    // 4. Park the hardware cursor on the requested row, or leave it on the last row.
    if (cursor) {
      const linesUp = newLiveLines.length - 1 - cursor.row;
      if (linesUp > 0) buffer += `\x1b[${linesUp}A`;
      buffer += `\x1b[${cursor.col + 1}G\x1b[?25h`;
    } else {
      buffer += "\x1b[?25l";
    }

    this.lastLiveLines = newLiveLines;
    this.lastCursorRow = newLiveLines.length > 0 ? cursorRow : -1;
    this.lastCursorCol = cursor ? cursor.col : -1;
    this.cursorVisible = cursor !== null;
    this.write(this.wrapSync(buffer));
  }

  /**
   * Fullscreen alternate-screen renderer: renders a scrollable chat viewport in
   * the upper region and pins the composer/status/spinner at the bottom.
   * Never writes to terminal scrollback, so resizes and spinner ticks never duplicate history.
   */
  private renderFullscreen(frame: Frame): void {
    const rows = Math.max(4, this.size.rows);
    const maxWidth = Math.max(1, this.size.cols - 1);
    const { lines: liveLines, cursor } = this.prepareLive(frame);
    const liveCount = Math.min(liveLines.length, Math.max(1, rows - 1));
    const pinnedLive = liveLines.slice(liveLines.length - liveCount);
    const liveStartRow = rows - liveCount;
    const chatBudget = liveStartRow;

    // Wrap committed chat lines cleanly to maxWidth so no line wraps at terminal edge.
    const chatPhysical: Line[] = [];
    for (const line of frame.committed) {
      for (const row of splitLineOnNewlines(this.asciiLine(line))) {
        if (row.length === 0 || lineWidth(row) <= maxWidth) {
          chatPhysical.push(row);
        } else {
          chatPhysical.push(...wrapRuns(row, maxWidth));
        }
      }
    }

    const maxScroll = Math.max(0, chatPhysical.length - chatBudget);
    this.lastMaxScroll = maxScroll;
    const scroll = Math.max(0, Math.min(frame.scrollOffset ?? 0, maxScroll));
    const end = chatPhysical.length - scroll;
    const start = Math.max(0, end - chatBudget);
    const visibleChat = chatPhysical.slice(start, end);

    if (scroll > 0 && chatBudget >= 2 && visibleChat.length > 0) {
      const hint =
        this.caps.unicode === "ascii"
          ? `  v ${scroll} line${scroll === 1 ? "" : "s"} below (PgDn / End)`
          : `  ↓ ${scroll} line${scroll === 1 ? "" : "s"} below (PgDn / End)`;
      visibleChat[visibleChat.length - 1] = [
        {
          text: hint.slice(0, maxWidth),
          style: "text.subtle",
        },
      ];
    }

    const screenLines: string[] = new Array<string>(rows).fill("");
    for (let i = 0; i < visibleChat.length; i++) {
      screenLines[i] = this.formatRow(visibleChat[i] as Line);
    }
    for (let i = 0; i < pinnedLive.length; i++) {
      screenLines[liveStartRow + i] = this.formatRow(pinnedLive[i] as Line);
    }

    const screenCursorRow = cursor ? liveStartRow + cursor.row : rows - 1;
    const screenCursorCol = cursor ? cursor.col : 0;
    const visible = cursor !== null;

    const fullRepaint = this.resizedSinceRender || this.lastScreenLines.length !== rows;
    let buffer = "";
    if (fullRepaint) {
      this.resizedSinceRender = false;
      buffer = "\x1b[H\x1b[2J";
      for (let r = 0; r < rows; r++) {
        const line = screenLines[r] ?? "";
        if (line.length > 0) {
          buffer += `\x1b[${r + 1};1H${line}`;
        }
      }
    } else {
      for (let r = 0; r < rows; r++) {
        const next = screenLines[r] ?? "";
        if (next !== this.lastScreenLines[r]) {
          buffer += `\x1b[${r + 1};1H\x1b[2K${next}`;
        }
      }
    }

    const cursorMoved =
      fullRepaint ||
      buffer.length > 0 ||
      screenCursorRow !== this.lastCursorRow ||
      screenCursorCol !== this.lastCursorCol ||
      visible !== this.cursorVisible;

    if (!cursorMoved) return;

    buffer += `\x1b[${screenCursorRow + 1};${screenCursorCol + 1}H`;
    buffer += visible ? "\x1b[?25h" : "\x1b[?25l";

    this.lastScreenLines = screenLines;
    this.lastCursorRow = screenCursorRow;
    this.lastCursorCol = screenCursorCol;
    this.cursorVisible = visible;
    this.write(this.wrapSync(buffer));
  }

  /** One committed line as terminal output: sanitized rows, each ending in CRLF. */
  private committedRows(line: Line): string {
    return splitLineOnNewlines(this.asciiLine(line))
      .map((row) => `${this.formatRow(row)}\r\n`)
      .join("");
  }

  /** The last committed lines that fill at most `budget` physical rows at the current width. */
  private committedTail(committed: Line[], budget: number): string {
    const cols = Math.max(1, this.size.cols);
    const parts: string[] = [];
    let used = 0;
    for (let i = committed.length - 1; i >= 0 && used < budget; i--) {
      const line = committed[i] as Line;
      for (const row of splitLineOnNewlines(this.asciiLine(line))) {
        used += Math.max(1, Math.ceil(lineWidth(row) / cols));
      }
      if (used > budget) break;
      parts.unshift(this.committedRows(line));
    }
    return parts.join("");
  }

  /**
   * Turns the frame's live lines into physical rows: newlines inside spans
   * become separate rows, control characters are stripped and every row is
   * clipped to cols - 1 (one column stays free to avoid pending-wrap issues,
   * notably on Windows Terminal), and the region is capped at rows - 1 rows.
   * The cursor row is remapped to match.
   */
  private prepareLive(frame: Frame): {
    lines: Line[];
    cursor: { row: number; col: number } | null;
  } {
    const maxWidth = Math.max(1, this.size.cols - 1);
    const lines: Line[] = [];
    let cursor: { row: number; col: number } | null = null;
    frame.live.forEach((line, i) => {
      if (frame.cursor && frame.cursor.row === i) {
        cursor = { row: lines.length, col: Math.min(Math.max(0, frame.cursor.col), maxWidth - 1) };
      }
      for (const row of splitLineOnNewlines(this.asciiLine(line))) {
        lines.push(truncateLine(row, maxWidth, this.caps.unicode === "ascii" ? "..." : "…"));
      }
    });
    // A live region taller than the screen cannot be redrawn in place (cursor-up
    // stops at the top row and every frame would leak into scrollback), so only
    // its last rows - 1 rows are drawn.
    const maxRows = Math.max(1, this.size.rows - 1);
    if (lines.length > maxRows) {
      const dropped = lines.length - maxRows;
      lines.splice(0, dropped);
      const c = cursor as { row: number; col: number } | null;
      cursor = c && c.row >= dropped ? { row: c.row - dropped, col: c.col } : null;
    }
    return { lines, cursor };
  }

  /** In ASCII mode, converts a line to ASCII before layout so clipping measures the final text. */
  private asciiLine(line: Line): Line {
    return this.caps.unicode === "ascii" ? lineToAscii(line) : line;
  }

  /** Formats one row; resets attributes if span text carried its own SGR codes. */
  private formatRow(line: Line): string {
    const out = this.resolver.formatLine(line);
    return line.some((span) => span.text.includes("\x1b")) ? `${out}\x1b[0m` : out;
  }

  /** Moves from the parked cursor row to column 0 of the live region's first row. */
  private moveToLiveTop(): string {
    return this.lastCursorRow > 0 ? `\x1b[${this.lastCursorRow}A\r` : "\r";
  }

  /**
   * Wraps a frame in DEC 2026 synchronized output on every TTY, so the
   * terminal shows it all at once (no flicker from clear-then-redraw).
   * Terminals without support ignore the mode.
   */
  private wrapSync(payload: string): string {
    return `\x1b[?2026h${payload}\x1b[?2026l`;
  }

  private write(data: string): void {
    try {
      this.stdout.write(data);
    } catch {
      // stream closed
    }
  }

  enterOverlay(_id: string): void {
    this.write("\x1b[?1049h\x1b[H"); // Alt screen
  }

  exitOverlay(_id: string): void {
    this.write("\x1b[?1049l"); // Normal screen
  }

  onResize(cb: (size: { cols: number; rows: number }) => void): () => void {
    this.resizeListeners.add(cb);
    return () => this.resizeListeners.delete(cb);
  }

  onInput(cb: (ev: InputEvent) => void): () => void {
    this.inputListeners.add(cb);
    return () => this.inputListeners.delete(cb);
  }

  async stop(_reason?: "exit" | "crash" | "suspend"): Promise<void> {
    // Detach input (every step is safe to repeat)
    if (this.stdin && this.inputHandler) {
      this.stdin.off("data", this.inputHandler);
      this.inputHandler = undefined;
    }
    this.decoder?.dispose();
    this.decoder = undefined;

    // Detach resize handlers
    if (this.resizeTimer) {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = undefined;
    }
    if (
      this.stdout &&
      this.resizeHandler &&
      typeof (this.stdout as unknown as { off?: (evt: string, cb: () => void) => void }).off ===
        "function"
    ) {
      (this.stdout as unknown as { off: (evt: string, cb: () => void) => void }).off(
        "resize",
        this.resizeHandler,
      );
      this.resizeHandler = undefined;
    }
    if (this.sigwinchHandler) {
      process.off("SIGWINCH", this.sigwinchHandler);
      this.sigwinchHandler = undefined;
    }

    this.restoreTerminalSync();
  }

  /**
   * Puts the terminal back the way the shell expects it, synchronously, so it
   * is safe from exit and crash handlers: cursor below the live region (so the
   * shell prompt does not overwrite the status line), keyboard protocols,
   * bracketed paste and autowrap reset, cursor visible, attributes reset, raw
   * mode off and stdin paused. Idempotent: only the first call writes.
   */
  getMaxScroll(): number {
    return this.lastMaxScroll;
  }

  restoreTerminalSync(): void {
    if (!this.isStarted) return;
    this.isStarted = false;

    let seq = "";
    if (this.mode === "fullscreen") {
      seq += `\x1b[?1006l\x1b[?1000l${KEYBOARD_RESTORE}\x1b[?2004l\x1b[?7h\x1b[?25h\x1b[0m\x1b[?1049l`;
    } else {
      const rowsBelow = this.lastLiveLines.length - 1 - this.lastCursorRow;
      if (this.lastCursorRow >= 0 && rowsBelow > 0) seq += `\x1b[${rowsBelow}B`;
      seq += `${KEYBOARD_RESTORE}\x1b[?2004l\x1b[?7h\x1b[?25h\x1b[0m\r\n`;
    }
    this.write(seq);

    const stdin = this.stdin as
      | (NodeJS.ReadableStream & { setRawMode?: (mode: boolean) => void })
      | undefined;
    if (stdin) {
      try {
        stdin.setRawMode?.(false);
      } catch {
        // not a TTY
      }
      try {
        stdin.pause();
      } catch {
        // stream already closed
      }
    }
  }
}
