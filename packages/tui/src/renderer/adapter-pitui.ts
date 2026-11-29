import process from "node:process";
import type { TerminalCaps } from "../caps/types.js";
import { lineWidth, prepareLiveLines } from "../components/utils.js";
import { ThemeResolver } from "../theme/resolver.js";
import { InputDecoder } from "./input.js";
import type { Frame, InputEvent, Renderer, RendererCaps, RendererOptions } from "./interface.js";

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
  private decoder?: InputDecoder | undefined;
  private resolver: ThemeResolver;
  private lastLiveLines: string[] = [];
  private lastLiveWidths: number[] = [];
  private lastCursorRow = -1;
  private lastCursorCol = -1;
  private forceRepaint = 0;
  private resizeTimer?: NodeJS.Timeout | undefined;
  private committedRenderedCount = 0;
  private isStarted = false;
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
      isTTY: caps.isTTY,
    };
    this.stdout = options.stdout ?? process.stdout;
    this.stdin = options.stdin;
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

  setTheme(theme: string): void {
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

  async start(_opts: { mode: "inline" | "fullscreen" } = { mode: "inline" }): Promise<void> {
    if (this.isStarted) return;
    this.isStarted = true;
    this.lastLiveLines = [];
    this.committedRenderedCount = 0;

    // Terminal mode setups
    let setupSeq = "\x1b[?25l"; // Hide cursor
    if (this.caps.bracketedPaste) {
      setupSeq += "\x1b[?2004h"; // Enable bracketed paste
    }
    // Always write Kitty keyboard protocol push and modifyOtherKeys on TTY
    setupSeq += "\x1b[>1u\x1b[>4;2m";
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

      this.decoder = new InputDecoder({
        onEvents: (events) => {
          for (const ev of events) {
            this.dispatchInput(ev);
          }
        },
      });
      this.inputHandler = (chunk: Buffer | string) => {
        if (!this.decoder) return;
        const events = this.decoder.feed(chunk);
        for (const ev of events) {
          this.dispatchInput(ev);
        }
      };
      this.stdin.on("data", this.inputHandler);
    }

    // Attach resize listeners
    const handleResize = () => {
      if (this.resizeTimer) clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => {
        const cols =
          (this.stdout as unknown as { columns?: number })?.columns ??
          (process.stdout?.columns || 80);
        const rows =
          (this.stdout as unknown as { rows?: number })?.rows ?? (process.stdout?.rows || 24);
        this.size.cols = cols;
        this.size.rows = rows;

        if (this.lastLiveWidths.length > 0) {
          let physRowsAbove = 0;
          const limit = Math.min(
            this.lastLiveWidths.length - 1,
            this.lastCursorRow >= 0 ? this.lastCursorRow : this.lastLiveWidths.length - 1,
          );
          for (let i = 0; i <= limit; i++) {
            const w = this.lastLiveWidths[i] ?? 0;
            physRowsAbove += Math.max(1, Math.ceil(w / cols));
          }
          this.forceRepaint = physRowsAbove;
        }

        for (const listener of this.resizeListeners) {
          try {
            listener({ cols, rows });
          } catch {
            // ignore listener errors
          }
        }
      }, 30);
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

    let buffer = "";

    // 1. Check for newly committed lines
    if (frame.committed.length < this.committedRenderedCount) {
      this.committedRenderedCount = 0;
    }
    const newCommittedLines = frame.committed.slice(this.committedRenderedCount);
    if (newCommittedLines.length > 0) {
      // Erase existing live lines first to commit above them
      if (this.lastLiveLines.length > 0) {
        const cursorRow =
          this.lastCursorRow >= 0 ? this.lastCursorRow : this.lastLiveLines.length - 1;
        if (cursorRow > 0) {
          buffer += `\x1b[${cursorRow}A\r`;
        } else {
          buffer += "\r";
        }
        buffer += "\x1b[0J";
      }
      for (const line of newCommittedLines) {
        buffer += `${this.resolver.formatLine(line)}\r\n`;
      }
      this.committedRenderedCount = frame.committed.length;
      this.lastLiveLines = [];
      this.lastCursorRow = -1;
      this.lastCursorCol = -1;
    }

    const cols = (this.stdout as unknown as { columns?: number })?.columns ?? this.size.cols ?? 80;
    const rows = (this.stdout as unknown as { rows?: number })?.rows ?? this.size.rows ?? 24;

    // Force repaint after terminal resize
    if (this.forceRepaint > 0) {
      const moveUp = Math.min(this.forceRepaint, rows - 1);
      if (moveUp > 0) {
        buffer += `\x1b[${moveUp}A\r\x1b[0J`;
      } else {
        buffer += "\r\x1b[0J";
      }
      this.forceRepaint = 0;
      this.lastLiveLines = [];
      this.lastCursorRow = -1;
      this.lastCursorCol = -1;
    }

    // 2. Differential live region rendering
    const maxLiveWidth = Math.max(1, cols - 1);
    const preparedLive = prepareLiveLines(frame.live, maxLiveWidth);
    this.lastLiveWidths = preparedLive.map((line) => lineWidth(line));
    let newLiveLines = preparedLive.map((line) => this.resolver.formatLine(line));
    if (newLiveLines.length > rows - 1) {
      newLiveLines = newLiveLines.slice(-(rows - 1));
    }

    if (newLiveLines.length === 0) {
      if (this.lastLiveLines.length > 0) {
        const cursorRow =
          this.lastCursorRow >= 0 ? this.lastCursorRow : this.lastLiveLines.length - 1;
        if (cursorRow > 0) {
          buffer += `\x1b[${cursorRow}A\r`;
        } else {
          buffer += "\r";
        }
        buffer += "\x1b[0J";
        this.lastLiveLines = [];
        this.lastCursorRow = -1;
        this.lastCursorCol = -1;
      }
      if (buffer.length > 0) {
        this.write(this.wrapSync(buffer));
      }
      return;
    }

    buffer += "\x1b[?7l";

    if (this.lastLiveLines.length === 0) {
      // Fresh live draw
      for (let i = 0; i < newLiveLines.length; i++) {
        buffer += `\x1b[2K${newLiveLines[i]}${i < newLiveLines.length - 1 ? "\r\n" : ""}`;
      }
    } else {
      // Line-by-line diff check
      const count = Math.max(newLiveLines.length, this.lastLiveLines.length);
      let hasDiff = false;

      for (let i = 0; i < count; i++) {
        if (newLiveLines[i] !== this.lastLiveLines[i]) {
          hasDiff = true;
          break;
        }
      }

      if (!hasDiff) {
        if (!frame.cursor) {
          if (this.lastCursorRow >= 0) {
            buffer += "\x1b[?25l";
          }
          if (buffer.length > 0) {
            buffer += "\x1b[?7h";
            this.write(this.wrapSync(buffer));
          }
          return;
        }

        const targetRow = frame.cursor.row;
        const targetCol = Math.max(0, frame.cursor.col);

        if (this.lastCursorRow === targetRow && this.lastCursorCol === targetCol) {
          // Cursor and lines unchanged: zero writes
          if (buffer.length > 0) {
            buffer += "\x1b[?7h";
            this.write(this.wrapSync(buffer));
          }
          return;
        }

        // Only the cursor moved (same lines): emit just the cursor move!
        const currentRow = this.lastCursorRow >= 0 ? this.lastCursorRow : newLiveLines.length - 1;
        const rowDiff = targetRow - currentRow;
        if (rowDiff > 0) {
          buffer += `\x1b[${rowDiff}B`;
        } else if (rowDiff < 0) {
          buffer += `\x1b[${-rowDiff}A`;
        }
        buffer += `\r\x1b[${targetCol + 1}G\x1b[?25h\x1b[?7h`;

        this.lastCursorRow = targetRow;
        this.lastCursorCol = targetCol;

        this.write(this.wrapSync(buffer));
        return;
      }

      // Move up to the start of previous live region (row 0)
      const cursorRow =
        this.lastCursorRow >= 0 ? this.lastCursorRow : this.lastLiveLines.length - 1;
      if (cursorRow > 0) {
        buffer += `\x1b[${cursorRow}A\r`;
      } else {
        buffer += "\r";
      }

      // Redraw live region
      for (let i = 0; i < newLiveLines.length; i++) {
        buffer += `\x1b[2K${newLiveLines[i]}${i < newLiveLines.length - 1 ? "\r\n" : ""}`;
      }

      // If previous live region was taller, clear remaining lines below
      if (this.lastLiveLines.length > newLiveLines.length) {
        if (newLiveLines.length === 0) {
          buffer += "\x1b[2K\x1b[0J\r";
        } else {
          buffer += "\x1b[0J";
        }
      }
    }

    // 3. Hardware cursor positioning inside live region
    if (frame.cursor && frame.cursor.row >= 0 && frame.cursor.row < newLiveLines.length) {
      const targetRow = frame.cursor.row;
      const targetCol = Math.max(0, frame.cursor.col);
      const linesUp = newLiveLines.length - 1 - targetRow;
      if (linesUp > 0) {
        buffer += `\x1b[${linesUp}A`;
      }
      buffer += `\r\x1b[${targetCol + 1}G\x1b[?25h`;
      this.lastCursorRow = targetRow;
      this.lastCursorCol = targetCol;
    } else {
      buffer += "\x1b[?25l";
      this.lastCursorRow = newLiveLines.length - 1;
      this.lastCursorCol = -1;
    }

    buffer += "\x1b[?7h";

    this.lastLiveLines = newLiveLines;

    if (buffer.length > 0) {
      this.write(this.wrapSync(buffer));
    }
  }

  private wrapSync(payload: string): string {
    if (this.caps.synchronizedOutput || this.caps.isTTY) {
      return `\x1b[?2026h${payload}\x1b[?2026l`;
    }
    return payload;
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

  restoreTerminalSync(): void {
    if (!this.isStarted) return;
    this.isStarted = false;

    // Detach stdin and restore mode
    if (this.stdin) {
      if (this.inputHandler) {
        this.stdin.off("data", this.inputHandler);
        this.inputHandler = undefined;
      }
      if (this.decoder) {
        this.decoder.dispose();
        this.decoder = undefined;
      }
      if (
        typeof (this.stdin as unknown as { setRawMode?: (mode: boolean) => void }).setRawMode ===
        "function"
      ) {
        try {
          (this.stdin as unknown as { setRawMode: (mode: boolean) => void }).setRawMode(false);
        } catch {
          // ignore
        }
      }
      if (typeof (this.stdin as unknown as { pause?: () => void }).pause === "function") {
        try {
          (this.stdin as unknown as { pause: () => void }).pause();
        } catch {
          // ignore
        }
      }
    }

    // Detach resize handlers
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

    // Move cursor below live region to protect status line
    let moveDownSeq = "";
    if (this.lastLiveLines.length > 0 && this.lastCursorRow >= 0) {
      const linesDown = Math.max(0, this.lastLiveLines.length - 1 - this.lastCursorRow);
      if (linesDown > 0) {
        moveDownSeq += `\x1b[${linesDown}B`;
      }
    }

    // Terminal mode restoration
    const restoreSeq = `${moveDownSeq}\r\x1b[<u\x1b[>4;0m\x1b[?2004l\x1b[?25h\x1b[0m\r\n`;
    this.write(restoreSeq);
    this.lastCursorRow = -1;
    this.lastCursorCol = -1;
    this.lastLiveLines = [];
  }

  async stop(_reason?: "exit" | "crash" | "suspend"): Promise<void> {
    this.restoreTerminalSync();
  }
}
