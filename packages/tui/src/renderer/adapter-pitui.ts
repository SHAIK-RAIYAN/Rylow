import process from "node:process";
import {
  applyProbeResult,
  PROBE_QUERY,
  ProbeParser,
  probeTimeoutMs,
  shouldProbe,
} from "../caps/probe.js";
import type { ProbeResult, TerminalCaps } from "../caps/types.js";
import { wrapRuns } from "../components/markdown.js";
import { lineWidth, splitLineOnNewlines, truncateLine } from "../components/utils.js";
import { lineToAscii } from "../theme/ascii.js";
import { ThemeResolver } from "../theme/resolver.js";
import type { Theme } from "../theme/tokens.js";
import { ESCAPE_TIMEOUT_MS, InputDecoder, REMOTE_ESCAPE_TIMEOUT_MS } from "./input.js";
import { notificationSequence } from "./notify.js";

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ANSI SGR escapes
const SGR_RE = /\x1b\[[0-9;:]*m/g;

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

/** Kitty keyboard protocol push (flag 1) and pop. */
const KITTY_PUSH = "\x1b[>1u";
const KITTY_POP = "\x1b[<u";
/** xterm modifyOtherKeys level 2 on and off (what makes Shift+Enter distinguishable in most terminals). */
const MODIFY_OTHER_KEYS_ON = "\x1b[>4;2m";
const MODIFY_OTHER_KEYS_OFF = "\x1b[>4;0m";
/** Focus reporting: the terminal sends CSI I / CSI O when it gains or loses focus. */
const FOCUS_ON = "\x1b[?1004h";
const FOCUS_OFF = "\x1b[?1004l";
/** Notifications closer together than this are one. */
const NOTIFY_MIN_GAP_MS = 1000;
/** Mouse reporting: press/release/wheel (1000) with SGR coordinates (1006). */
const MOUSE_ON = "\x1b[?1000h\x1b[?1006h";
const MOUSE_OFF = "\x1b[?1006l\x1b[?1000l";
/** Most rows of transcript printed to scrollback when fullscreen is left. */
const MAX_TRANSCRIPT_ROWS = 50_000;

/** Glyphs the legacy Windows console font may lack: square corners, plain spinner. */
function toBasic(text: string): string {
  return text
    .replace(/[╭]/g, "┌")
    .replace(/[╮]/g, "┐")
    .replace(/[╰]/g, "└")
    .replace(/[╯]/g, "┘")
    .replace(/[\u2800-\u28ff]/g, "*");
}

/** Wrapped chat rows built so far for one width (append-only while the history grows). */
interface WrapState {
  width: number;
  unicode: RendererCaps["unicode"];
  /** The committed lines already wrapped, by identity. */
  refs: Line[];
  rows: Line[];
}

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
  private resizeListeners = new Set<(size: { cols: number; rows: number }) => void>();
  private inputListeners = new Set<(ev: InputEvent) => void>();
  private resizeHandler?: (() => void) | undefined;
  private sigwinchHandler?: (() => void) | undefined;
  private termCaps: TerminalCaps;
  private readonly mouse: boolean;
  private readonly env: NodeJS.ProcessEnv;
  private readonly screen: "fullscreen" | "inline" | undefined;
  private readonly focusEvents: boolean;
  private focusOn = false;
  private focused = true;
  private lastNotifyAt = Number.NEGATIVE_INFINITY;
  private lastFrame?: Frame | undefined;
  private readonly probeEnabled: boolean;
  private readonly themeForBackground: RendererOptions["themeForBackground"];
  /** The probe runs at most once per renderer, whatever happens to start()/stop(). */
  private probeStarted = false;
  private probeParser?: ProbeParser | undefined;
  private probeTimer?: ReturnType<typeof setTimeout> | undefined;
  private probeResult?: ProbeResult | undefined;
  private probeListeners = new Set<(r: ProbeResult) => void>();
  /** Re-reads the output size; set by start(). */
  private checkSize?: (() => void) | undefined;
  private mouseOn = false;
  private kittyPushed = false;
  private modifyOtherKeysOn = false;
  private wrapState?: WrapState | undefined;
  /** Committed lines of the last fullscreen frame, printed to scrollback on exit. */
  private lastCommitted: Line[] = [];
  private lastMaxScroll = 0;
  private finalLine: string | null = null;
  private stopReason: "exit" | "crash" | "suspend" = "exit";
  private eofListeners = new Set<() => void>();
  private endHandler?: (() => void) | undefined;

  constructor(caps: TerminalCaps, options: RendererOptions = {}) {
    this.termCaps = caps;
    this.mouse = options.mouse !== false;
    this.env = options.env ?? process.env;
    this.screen = options.screen;
    this.focusEvents = options.focusEvents === true;
    this.probeEnabled = options.probe === true;
    this.themeForBackground = options.themeForBackground;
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
    this.resolver = new ThemeResolver({
      theme: options.theme,
      colorDepth: this.caps.colorDepth,
      unicode: this.caps.unicode,
      // NO_COLOR removes colors only: keep bold, underline and the inverse cursor.
      attributes: caps.isTTY && Boolean(process.env.NO_COLOR),
    });
    this.size = {
      cols: options.cols ?? (process.stdout?.columns || 80),
      rows: options.rows ?? (process.stdout?.rows || 24),
    };
  }

  getMaxScroll(): number {
    return this.lastMaxScroll;
  }

  setFinalLine(text: string | null): void {
    this.finalLine = text;
  }

  onEof(cb: () => void): () => void {
    this.eofListeners.add(cb);
    return () => this.eofListeners.delete(cb);
  }

  getProbeResult(): ProbeResult | undefined {
    return this.probeResult;
  }

  onProbe(cb: (result: ProbeResult) => void): () => void {
    this.probeListeners.add(cb);
    return () => this.probeListeners.delete(cb);
  }

  isFocused(): boolean {
    return this.focused;
  }

  notify(text: string): void {
    if (!this.isStarted || this.focused) return;
    const now = Date.now();
    if (now - this.lastNotifyAt < NOTIFY_MIN_GAP_MS) return;
    this.lastNotifyAt = now;
    this.write(notificationSequence(text, this.termCaps));
  }

  getResolver(): ThemeResolver {
    return this.resolver;
  }

  setTheme(theme: string | Theme): void {
    this.resolver.setTheme(theme);
  }

  dispatchInput(ev: InputEvent): void {
    if (ev.type === "focus") this.focused = ev.focused;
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
    // ui.screen = "inline" (or --no-alt-screen) wins over the mode the app asks for.
    this.mode = this.screen === "inline" ? "inline" : opts.mode;
    this.lastLiveLines = [];
    this.lastScreenLines = [];
    this.lastCursorRow = -1;
    this.lastCursorCol = -1;
    this.cursorVisible = false;
    this.committedRenderedCount = 0;
    this.lastCommitted = [];
    this.lastMaxScroll = 0;
    this.wrapState = undefined;
    this.stopReason = "exit";

    // Terminal mode setups
    this.mouseOn = this.mode === "fullscreen" && this.mouse;
    let setupSeq = this.mode === "fullscreen" ? "\x1b[?1049h\x1b[H\x1b[2J\x1b[?25l" : "\x1b[?25l";
    if (this.mouseOn) setupSeq += MOUSE_ON;
    this.focusOn = this.focusEvents && this.termCaps.isTTY;
    this.focused = true;
    if (this.focusOn) setupSeq += FOCUS_ON;
    if (this.caps.bracketedPaste) {
      setupSeq += "\x1b[?2004h"; // Enable bracketed paste
    }
    // Ask for distinguishable modified keys (Shift+Enter, Ctrl+letters).
    // xterm modifyOtherKeys 2 goes to every TTY except GNU screen (terminals
    // without support ignore it, and it is what keeps Shift+Enter working in
    // Windows Terminal); the kitty keyboard protocol only where it is known
    // or probed to be supported.
    this.modifyOtherKeysOn = this.termCaps.isTTY && this.termCaps.multiplexer !== "screen";
    this.kittyPushed = this.caps.kittyKeyboard && this.termCaps.multiplexer !== "screen";
    if (this.kittyPushed) setupSeq += KITTY_PUSH;
    if (this.modifyOtherKeysOn) setupSeq += MODIFY_OTHER_KEYS_ON;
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
        focusEvents: this.focusOn,
        escapeTimeoutMs: this.termCaps.remote ? REMOTE_ESCAPE_TIMEOUT_MS : ESCAPE_TIMEOUT_MS,
        // Windows Terminal and VS Code send 0x08 for Ctrl+Backspace (and 0x7f for Backspace).
        ctrlBackspace:
          this.termCaps.windowsConsole === "windows-terminal" ||
          this.termCaps.windowsConsole === "vscode" ||
          this.termCaps.terminal.name === "vscode",
      });
      this.decoder = decoder;
      this.inputHandler = (incoming: Buffer | string) => {
        let chunk = incoming;
        if (this.probeParser) {
          // Probe replies are taken out of the stream; typing passes through.
          let rest = this.probeParser.feed(
            typeof incoming === "string" ? incoming : incoming.toString("utf8"),
          );
          if (this.probeParser.result.complete) rest += this.finishProbe(false);
          if (rest.length === 0) return;
          chunk = rest;
        }
        for (const ev of decoder.feed(chunk)) {
          this.dispatchInput(ev);
        }
      };
      this.stdin.on("data", this.inputHandler);
      // EOF: hand over whatever input was still buffered, then tell the app.
      this.endHandler = () => {
        for (const ev of decoder.flush()) this.dispatchInput(ev);
        for (const listener of [...this.eofListeners]) {
          try {
            listener();
          } catch {
            // ignore listener errors
          }
        }
      };
      this.stdin.once("end", this.endHandler);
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
    this.checkSize = () => {
      // Windows has no SIGWINCH and some terminals drop resize events: compare
      // the stream's own size with ours on every render. Only a real change acts.
      const out = this.stdout as unknown as { columns?: number; rows?: number };
      if (typeof out.columns !== "number" || typeof out.rows !== "number") return;
      if (out.columns <= 0 || out.rows <= 0) return;
      if (out.columns !== this.size.cols || out.rows !== this.size.rows) handleResize();
    };

    this.startProbe();
  }

  /**
   * Sends the one capability query once input is wired. The replies arrive on
   * stdin, are taken out by the parser and upgrade the caps when they land;
   * nothing waits for them.
   */
  private startProbe(): void {
    if (!this.probeEnabled || this.probeStarted || !this.stdin || !this.inputHandler) return;
    if (!shouldProbe(this.termCaps, this.env)) return;
    this.probeStarted = true;
    this.probeParser = new ProbeParser();
    this.write(PROBE_QUERY);
    this.probeTimer = setTimeout(() => {
      this.probeTimer = undefined;
      const rest = this.finishProbe(true);
      if (rest && this.decoder) {
        for (const ev of this.decoder.feed(rest)) this.dispatchInput(ev);
      }
    }, probeTimeoutMs(this.termCaps));
    this.probeTimer.unref?.();
  }

  /**
   * Closes the probe (DA1 arrived, or the time limit passed) and applies what
   * it learned. Returns input bytes the parser was still holding.
   */
  private finishProbe(timedOut: boolean): string {
    const parser = this.probeParser;
    if (!parser) return "";
    this.probeParser = undefined;
    if (this.probeTimer) {
      clearTimeout(this.probeTimer);
      this.probeTimer = undefined;
    }
    if (timedOut) parser.timeout();
    const rest = parser.flush();
    const result = parser.result;
    this.probeResult = result;

    this.termCaps = applyProbeResult(this.termCaps, result);
    if (result.synchronizedOutput !== undefined) {
      this.caps.synchronizedOutput = result.synchronizedOutput;
    }
    if (result.kittyKeyboard === true && !this.caps.kittyKeyboard) {
      this.caps.kittyKeyboard = true;
      // Never under GNU screen; under tmux only because the terminal reported it.
      if (!this.kittyPushed && this.termCaps.multiplexer !== "screen" && this.isStarted) {
        this.kittyPushed = true;
        this.write(KITTY_PUSH);
      }
    }
    if (result.background && this.themeForBackground) {
      try {
        const theme = this.themeForBackground(result.background);
        if (theme) {
          this.resolver.setTheme(theme);
          // One repaint with the new colors.
          if (this.lastFrame) this.render(this.lastFrame);
        }
      } catch {
        // a theme callback must not break input
      }
    }
    for (const listener of [...this.probeListeners]) {
      try {
        listener(result);
      } catch {
        // ignore listener errors
      }
    }
    return rest;
  }

  render(frame: Frame): void {
    if (!this.isStarted) return;
    this.lastFrame = frame;
    this.checkSize?.();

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

    // Wrapped rows are cached per width: only newly committed lines are wrapped.
    this.lastCommitted = frame.committed;
    const chatPhysical = this.wrappedHistory(frame.committed, maxWidth);

    const maxScroll = Math.max(0, chatPhysical.length - chatBudget);
    this.lastMaxScroll = maxScroll;
    const scroll = Math.max(0, Math.min(frame.scrollOffset ?? 0, maxScroll));
    const end = chatPhysical.length - scroll;
    const start = Math.max(0, end - chatBudget);
    const visibleChat = chatPhysical.slice(start, end);

    if (scroll > 0 && chatBudget >= 2 && visibleChat.length > 0) {
      const noun = `new line${scroll === 1 ? "" : "s"}`;
      const hint =
        this.caps.unicode === "ascii"
          ? `  v ${scroll} ${noun} - End to jump to latest`
          : `  ↓ ${scroll} ${noun} · End to jump to latest`;
      visibleChat[visibleChat.length - 1] = truncateLine(
        [{ text: hint, style: "text.subtle" }],
        maxWidth,
        this.caps.unicode === "ascii" ? "..." : "…",
      );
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

  /**
   * Committed lines as wrapped physical rows at `width`. The result is kept
   * between frames and extended with the lines committed since, so a frame does
   * not re-wrap the whole history; a different width or a replaced history
   * rebuilds it.
   */
  private wrappedHistory(committed: Line[], width: number): Line[] {
    let st = this.wrapState;
    let from = 0;
    if (
      st &&
      st.width === width &&
      st.unicode === this.caps.unicode &&
      committed.length >= st.refs.length &&
      st.refs.every((ref, i) => ref === committed[i])
    ) {
      from = st.refs.length;
    } else {
      st = { width, unicode: this.caps.unicode, refs: [], rows: [] };
      this.wrapState = st;
    }
    for (let i = from; i < committed.length; i++) {
      const line = committed[i] as Line;
      st.refs.push(line);
      for (const row of splitLineOnNewlines(this.displayLine(line))) {
        if (row.length === 0 || lineWidth(row) <= width) st.rows.push(row);
        else st.rows.push(...wrapRuns(row, width));
      }
    }
    return st.rows;
  }

  /** The conversation as it was on screen, plus the final line, for normal scrollback. */
  private transcript(): string {
    const maxWidth = Math.max(1, this.size.cols - 1);
    const rows = this.wrappedHistory(this.lastCommitted, maxWidth);
    let out = "";
    for (const row of rows.slice(-MAX_TRANSCRIPT_ROWS)) out += `${this.formatRow(row)}\r\n`;
    out += this.finalLineRows(rows.length > 0);
    return out;
  }

  private finalLineRows(blankBefore: boolean): string {
    if (!this.finalLine) return "";
    const text = this.displayLine([{ text: this.finalLine, style: "text.subtle" }]);
    let out = blankBefore ? "\r\n" : "";
    for (const row of splitLineOnNewlines(text)) out += `${this.formatRow(row)}\r\n`;
    return out;
  }

  /** One committed line as terminal output: sanitized rows, each ending in CRLF. */
  private committedRows(line: Line): string {
    return splitLineOnNewlines(this.displayLine(line))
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
      for (const row of splitLineOnNewlines(this.displayLine(line))) {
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
      for (const row of splitLineOnNewlines(this.displayLine(line))) {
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

  /**
   * Converts a line for the terminal's Unicode level before layout, so
   * clipping measures the final text: ASCII for "ascii", square corners and a
   * plain spinner for "basic" (legacy console fonts).
   */
  private displayLine(line: Line): Line {
    if (this.caps.unicode === "ascii") return lineToAscii(line);
    if (this.caps.unicode === "basic") {
      return line.map((span) => ({ ...span, text: toBasic(span.text) }));
    }
    return line;
  }

  /** Formats one row; resets attributes if span text carried its own SGR codes. */
  private formatRow(line: Line): string {
    // NO_COLOR: colour codes in model or tool text must not reach the terminal.
    const clean =
      this.caps.colorDepth === 0 && line.some((span) => span.text.includes("\x1b"))
        ? line.map((span) => ({ ...span, text: span.text.replace(SGR_RE, "") }))
        : line;
    const out = this.resolver.formatLine(clean);
    return line.some((span) => span.text.includes("\x1b")) ? `${out}\x1b[0m` : out;
  }

  /** Moves from the parked cursor row to column 0 of the live region's first row. */
  private moveToLiveTop(): string {
    return this.lastCursorRow > 0 ? `\x1b[${this.lastCursorRow}A\r` : "\r";
  }

  /**
   * Wraps a frame in DEC 2026 synchronized output where the terminal supports
   * it (detected or probed), so it shows the frame all at once (no flicker
   * from clear-then-redraw).
   */
  private wrapSync(payload: string): string {
    return this.caps.synchronizedOutput ? `\x1b[?2026h${payload}\x1b[?2026l` : payload;
  }

  private write(data: string): void {
    try {
      this.stdout.write(data);
    } catch {
      // stream closed
    }
  }

  // Fullscreen already owns the alternate screen: leaving it here would drop
  // the app to the normal screen and never repaint. Overlays only make sense
  // inline, where they borrow the alternate screen.
  enterOverlay(_id: string): void {
    if (this.mode === "fullscreen") return;
    this.write("\x1b[?1049h\x1b[H"); // Alt screen
  }

  exitOverlay(_id: string): void {
    if (this.mode === "fullscreen") return;
    this.write("\x1b[?1049l"); // Normal screen
    this.lastScreenLines = [];
  }

  onResize(cb: (size: { cols: number; rows: number }) => void): () => void {
    this.resizeListeners.add(cb);
    return () => this.resizeListeners.delete(cb);
  }

  onInput(cb: (ev: InputEvent) => void): () => void {
    this.inputListeners.add(cb);
    return () => this.inputListeners.delete(cb);
  }

  async stop(reason?: "exit" | "crash" | "suspend"): Promise<void> {
    this.stopReason = reason ?? "exit";
    // Detach input (every step is safe to repeat)
    if (this.stdin && this.inputHandler) {
      this.stdin.off("data", this.inputHandler);
      this.inputHandler = undefined;
    }
    if (this.stdin && this.endHandler) {
      this.stdin.off("end", this.endHandler);
      this.endHandler = undefined;
    }
    this.decoder?.dispose();
    this.decoder = undefined;
    if (this.probeTimer) {
      clearTimeout(this.probeTimer);
      this.probeTimer = undefined;
    }
    this.probeParser = undefined;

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
  restoreTerminalSync(): void {
    if (!this.isStarted) return;
    this.isStarted = false;

    let seq = "";
    const keyboardRestore =
      (this.kittyPushed ? KITTY_POP : "") + (this.modifyOtherKeysOn ? MODIFY_OTHER_KEYS_OFF : "");
    if (this.mode === "fullscreen") {
      seq += `${this.mouseOn ? MOUSE_OFF : ""}${this.focusOn ? FOCUS_OFF : ""}${keyboardRestore}\x1b[?2004l\x1b[?7h\x1b[?25h\x1b[0m\x1b[?1049l`;
      // The alternate screen vanishes with its content: put the conversation
      // into normal scrollback so it is not lost (and the resume hint after it).
      if (this.stopReason !== "suspend") seq += this.transcript();
    } else {
      const rowsBelow = this.lastLiveLines.length - 1 - this.lastCursorRow;
      if (this.lastCursorRow >= 0 && rowsBelow > 0) seq += `\x1b[${rowsBelow}B`;
      seq += `${this.focusOn ? FOCUS_OFF : ""}${keyboardRestore}\x1b[?2004l\x1b[?7h\x1b[?25h\x1b[0m\r\n`;
      seq += this.finalLineRows(false);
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
