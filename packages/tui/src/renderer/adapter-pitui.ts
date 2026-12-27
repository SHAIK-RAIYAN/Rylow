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
import type { RenderCtx } from "../components/types.js";
import { lineWidth, splitLineOnNewlines, truncateLine } from "../components/utils.js";
import { lineToAscii } from "../theme/ascii.js";
import { resolveColorRgb } from "../theme/palette.js";
import { ThemeResolver } from "../theme/resolver.js";
import type { Theme } from "../theme/tokens.js";
import { blockEditCount, blockOfLine, type HistoryBlock } from "./history-blocks.js";
import { ESCAPE_TIMEOUT_MS, InputDecoder, REMOTE_ESCAPE_TIMEOUT_MS } from "./input.js";
import {
  type Frame,
  type InputEvent,
  type Line,
  openIntoLive,
  type Renderer,
  type RendererCaps,
  type RendererOptions,
} from "./interface.js";
import { notificationSequence } from "./notify.js";

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ANSI SGR escapes
const SGR_RE = /\x1b\[[0-9;:]*m/g;

/** Scroll anchor key of the open (streaming) block. */
const OPEN_BLOCK = Object.freeze({ open: true });

/** Resize events closer together than this produce one redraw. */
const RESIZE_DEBOUNCE_MS = 30;

/** Kitty keyboard protocol push (flag 1) and pop. */
const KITTY_PUSH = "\x1b[>1u";
const KITTY_POP = "\x1b[<u";
/** Flags 1 (disambiguate) | 2 (event types) | 8 (every key) | 16 (associated text): hold-to-talk. */
const KITTY_REPORT_PUSH = "\x1b[>27u";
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

/** stdin as a TTY may be: raw mode exists only on a real terminal. */
type TtyInput = NodeJS.ReadableStream & { setRawMode?: (mode: boolean) => unknown };
/** stdout as a TTY may be: the size exists only on a real terminal. */
type TtyOutput = NodeJS.WritableStream & { columns?: number; rows?: number };

/** Glyphs the legacy Windows console font may lack: square corners, plain spinner. */
function toBasic(text: string): string {
  return text
    .replace(/[╭]/g, "┌")
    .replace(/[╮]/g, "┐")
    .replace(/[╰]/g, "└")
    .replace(/[╯]/g, "┘")
    .replace(/[\u2800-\u28ff]/g, "*");
}

/** One history item (a block, or a plain line) and the physical rows it occupies. */
interface Seg {
  key: object;
  start: number;
  count: number;
}

/** Wrapped chat rows built so far for one width (append-only while the history grows). */
interface WrapState {
  width: number;
  unicode: RendererCaps["unicode"];
  themeVersion: number;
  blockEdits: number;
  /** The committed lines already laid out, by identity. */
  refs: Line[];
  rows: Line[];
  segs: Seg[];
  segByKey: Map<object, Seg>;
}

/** The top visible chat row, as an item and a row inside it: stable across reflow and new content. */
interface ScrollAnchor {
  key: object;
  row: number;
}

/**
 * PiTuiRenderer: High-performance inline differential terminal renderer
 * Uses append-only committed scrollback and DEC 2026 synchronized output
 */
export class PiTuiRenderer implements Renderer {
  readonly caps: RendererCaps;
  readonly size: { cols: number; rows: number };
  private stdout: TtyOutput;
  private stdin?: TtyInput | undefined;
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
  private readonly probeEnabled: boolean;
  /** Fill the fullscreen screen with the theme background (see paintBackground in RendererOptions). */
  private paintBg: boolean;
  private readonly setTerminalBg: boolean;
  /** The OSC 11 color last sent, so it is restored (OSC 111) on exit. */
  private terminalBgSent = false;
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
  /** A second kitty flag set (key press and release reports) is on the terminal's stack. */
  private keyReportsOn = false;
  /** The app wants key reports: pushed again when the terminal is re-entered (suspend, editor). */
  private keyReportsWanted = false;
  private modifyOtherKeysOn = false;
  private wrapState?: WrapState | undefined;
  /** Block layouts per width, theme and block version. */
  private blockCache = new WeakMap<HistoryBlock, { key: string; rows: Line[] }>();
  private themeVersion = 0;
  /** Where the view is pinned while the chat is scrolled up; undefined while following the bottom. */
  private scrollAnchor?: ScrollAnchor | undefined;
  /** Scroll offset (rows above the bottom) the last frame used. */
  private lastScroll = 0;
  /** Chat rows in total when the user left the bottom; rows added after it are "new". */
  private pauseTotal?: number | undefined;
  private lastLayoutWidth?: number | undefined;
  private lastFrame?: Frame | undefined;
  /** stdout.write returned false: frames are coalesced until it drains. */
  private backpressured = false;
  private dirtyWhileBlocked = false;
  private drainHandler?: (() => void) | undefined;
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
    this.paintBg = options.paintBackground === true;
    this.setTerminalBg = options.terminalBackground === true;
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
      hyperlinks: caps.hyperlinks,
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

  isBackpressured(): boolean {
    return this.backpressured;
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
    // Blocks are laid out again with the new theme.
    this.themeVersion += 1;
    this.syncTerminalBackground();
  }

  setPaintBackground(on: boolean): void {
    if (this.paintBg === on) return;
    this.paintBg = on;
    // Every row changes: draw the whole screen again.
    this.lastScreenLines = [];
    if (this.isStarted && this.lastFrame) this.render(this.lastFrame);
  }

  /** The clip marker for the terminal's Unicode level. */
  private ellipsis(): string {
    return this.caps.unicode === "ascii" ? "..." : "…";
  }

  /** Painting is on, and there is a screen to paint (fullscreen only; inline keeps the terminal's background). */
  private painting(): boolean {
    return this.paintBg && this.mode === "fullscreen" && this.caps.colorDepth > 0;
  }

  /** OSC 11: the terminal's own background follows the theme (opt-in); restored by OSC 111. */
  private syncTerminalBackground(): void {
    if (!this.setTerminalBg || !this.isStarted || this.caps.colorDepth < 24) return;
    const style = this.resolver.resolveStyle("bg");
    const rgb = style?.bg ? resolveColorRgb(style.bg, this.resolver.getTheme().palette) : null;
    if (!rgb) return;
    const h = (n: number): string => n.toString(16).padStart(2, "0");
    this.terminalBgSent = true;
    this.write(`\x1b]11;#${h(rgb.r)}${h(rgb.g)}${h(rgb.b)}\x1b\\`);
  }

  /** Scroll offset (rows above the bottom of the chat) the last fullscreen frame drew at. */
  getScrollOffset(): number {
    return this.lastScroll;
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
    this.scrollAnchor = undefined;
    this.lastScroll = 0;
    this.pauseTotal = undefined;
    this.lastLayoutWidth = undefined;
    this.backpressured = false;
    this.dirtyWhileBlocked = false;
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
    if (this.kittyPushed && this.keyReportsWanted) {
      setupSeq += KITTY_REPORT_PUSH;
      this.keyReportsOn = true;
    }
    if (this.modifyOtherKeysOn) setupSeq += MODIFY_OTHER_KEYS_ON;
    this.write(setupSeq);
    this.syncTerminalBackground();

    // Wire stdin if available with raw mode
    if (this.stdin) {
      // Test doubles and pipes may lack any of these methods, so each is checked.
      const stdin = this.stdin;
      if (typeof stdin.setRawMode === "function") {
        try {
          stdin.setRawMode(true);
        } catch {
          // not a TTY: input stays cooked, nothing else to do
        }
      }
      if (typeof stdin.resume === "function") {
        try {
          stdin.resume();
        } catch {
          // stream already closed: no input will arrive
        }
      }
      if (typeof stdin.setEncoding === "function") {
        try {
          stdin.setEncoding("utf8");
        } catch {
          // stream already closed: no input will arrive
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
      // A size of 0 (a pty not sized yet) is no size: layout needs at least one column.
      const out = this.stdout;
      const cols = out.columns && out.columns > 0 ? out.columns : process.stdout?.columns || 80;
      const rows = out.rows && out.rows > 0 ? out.rows : process.stdout?.rows || 24;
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
        // Frames that arrived during the drag were held back: draw the last one now
        // (a no-op when a listener already did).
        if (this.dirtyWhileBlocked && this.lastFrame && !this.backpressured) {
          this.dirtyWhileBlocked = false;
          this.render(this.lastFrame);
        }
      }, RESIZE_DEBOUNCE_MS);
    };

    if (this.stdout && typeof this.stdout.on === "function") {
      this.resizeHandler = handleResize;
      this.stdout.on("resize", this.resizeHandler);
    }
    if (process.platform !== "win32") {
      this.sigwinchHandler = handleResize;
      process.on("SIGWINCH", this.sigwinchHandler);
    }
    this.checkSize = () => {
      // Windows has no SIGWINCH and some terminals drop resize events: compare
      // the stream's own size with ours on every render. Only a real change acts.
      const out = this.stdout;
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
        if (this.keyReportsWanted && !this.keyReportsOn) {
          this.keyReportsOn = true;
          this.write(KITTY_REPORT_PUSH);
        }
      }
    }
    if (result.background && this.themeForBackground) {
      try {
        const theme = this.themeForBackground(result.background);
        if (theme) {
          // setTheme also bumps the theme version, so cached blocks re-render in the new colors.
          this.setTheme(theme);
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

  render(input: Frame): void {
    if (!this.isStarted) return;
    let frame = input;
    this.lastFrame = frame;
    this.checkSize?.();
    // One full repaint per resize burst: frames wait for the debounce timer.
    // A slow terminal (stdout.write returned false) gets one frame, the latest,
    // when it drains.
    // Fullscreen still works out its layout and scroll position (cheap, cached), so
    // getScrollOffset stays current; it only holds back the terminal write.
    if (this.mode !== "fullscreen" && this.holdFrames()) {
      this.dirtyWhileBlocked = true;
      return;
    }

    if (this.mode === "fullscreen") {
      if (frame.screen) this.renderScreenView(frame.screen);
      else this.renderFullscreen(frame);
      return;
    }
    frame = openIntoLive(frame);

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

    // Same number of rows, nothing new for scrollback: redraw only the rows that changed
    // (a spinner tick writes one row, not the whole live region).
    if (
      !this.resizedSinceRender &&
      newCommittedLines.length === 0 &&
      newLiveLines.length > 0 &&
      newLiveLines.length === this.lastLiveLines.length &&
      this.lastCursorRow >= 0
    ) {
      let seq = "";
      let at = this.lastCursorRow;
      for (let i = 0; i < newLiveLines.length; i++) {
        const next = newLiveLines[i] as string;
        if (next === this.lastLiveLines[i]) continue;
        const delta = i - at;
        if (delta > 0) seq += `\x1b[${delta}B`;
        if (delta < 0) seq += `\x1b[${-delta}A`;
        seq += `\r\x1b[2K\x1b[?7l${next}\x1b[?7h`;
        at = i;
      }
      const toCursor = cursorRow - at;
      if (toCursor > 0) seq += `\x1b[${toCursor}B`;
      if (toCursor < 0) seq += `\x1b[${-toCursor}A`;
      seq += cursor ? `\x1b[${cursor.col + 1}G\x1b[?25h` : "\x1b[?25l";
      this.lastLiveLines = newLiveLines;
      this.lastCursorRow = cursorRow;
      this.lastCursorCol = cursor ? cursor.col : -1;
      this.cursorVisible = cursor !== null;
      this.write(this.wrapSync(seq));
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

  /** True while a resize burst or a backed-up stdout means the next frame must wait. */
  private holdFrames(): boolean {
    return this.resizeTimer !== undefined || this.backpressured;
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

    // Blocks are laid out per width and cached; only new history is laid out again.
    this.lastCommitted = frame.committed;
    const st = this.layoutHistory(frame.committed, maxWidth);
    // The open (streaming) block follows the history; it is laid out on every frame.
    const histRows = st.rows;
    const openRows: Line[] = [];
    for (const line of frame.open ?? []) {
      for (const row of this.layoutLine(line, maxWidth)) openRows.push(row);
    }
    const total = histRows.length + openRows.length;
    const widthChanged = this.lastLayoutWidth !== undefined && this.lastLayoutWidth !== maxWidth;
    this.lastLayoutWidth = maxWidth;

    const maxScroll = Math.max(0, total - chatBudget);
    this.lastMaxScroll = maxScroll;
    // Scrolled up and the caller did not move the view since the last frame:
    // keep the same content on top (new rows, a finished message or a reflow
    // must not move it). Otherwise the caller's offset is taken as given.
    const requested = Math.max(0, frame.scrollOffset ?? 0);
    let scrollWanted = requested;
    const anchor = this.scrollAnchor;
    if (requested > 0 && requested === this.lastScroll && anchor) {
      if (anchor.key === OPEN_BLOCK) {
        // Inside the streaming block: rows above it do not change when it is committed, so
        // its position is a plain row number.
        scrollWanted = total - (anchor.row + chatBudget);
      } else {
        const seg = st.segByKey.get(anchor.key);
        if (seg) {
          const top = seg.start + Math.min(anchor.row, Math.max(0, seg.count - 1));
          scrollWanted = total - (top + chatBudget);
        }
      }
    }
    const scroll = Math.max(0, Math.min(scrollWanted, maxScroll));
    this.lastScroll = scroll;
    const end = total - scroll;
    const start = Math.max(0, end - chatBudget);
    const hist = histRows.length;
    const visibleChat = start < hist ? histRows.slice(start, Math.min(end, hist)) : [];
    if (end > hist) {
      // A loop, not push(...rows): a long streaming block must not overflow the call stack.
      for (const row of openRows.slice(Math.max(0, start - hist), end - hist))
        visibleChat.push(row);
    }

    if (scroll > 0) {
      if (start >= hist) {
        this.scrollAnchor = { key: OPEN_BLOCK, row: start };
      } else {
        const seg = segAtRow(st.segs, start);
        this.scrollAnchor = seg ? { key: seg.key, row: start - seg.start } : undefined;
      }
      if (this.pauseTotal === undefined || widthChanged || total < this.pauseTotal) {
        this.pauseTotal = total;
      }
    } else {
      this.scrollAnchor = undefined;
      this.pauseTotal = undefined;
    }

    if (scroll > 0 && chatBudget >= 2 && visibleChat.length > 0) {
      const fresh = Math.max(0, total - (this.pauseTotal ?? total));
      const ascii = this.caps.unicode === "ascii";
      const arrow = ascii ? "v" : "↓";
      const sep = ascii ? "-" : "·";
      const count = fresh > 0 ? `${fresh} new line${fresh === 1 ? "" : "s"} ${sep} ` : "";
      visibleChat[visibleChat.length - 1] = truncateLine(
        [{ text: `  ${arrow} ${count}End to jump to latest`, style: "text.subtle" }],
        maxWidth,
        this.ellipsis(),
      );
    }

    if (this.holdFrames()) {
      this.dirtyWhileBlocked = true;
      return;
    }

    const screenLines: string[] = new Array<string>(rows).fill("");
    for (let i = 0; i < visibleChat.length; i++) {
      screenLines[i] = this.formatScreenRow(visibleChat[i] as Line);
    }
    for (let i = 0; i < pinnedLive.length; i++) {
      screenLines[liveStartRow + i] = this.formatScreenRow(pinnedLive[i] as Line);
    }

    this.paintScreen(
      rows,
      screenLines,
      cursor ? { row: liveStartRow + cursor.row, col: cursor.col } : null,
    );
  }

  /**
   * A full-screen view (Frame.screen, e.g. /settings) replaces the chat and the live region.
   * The history layout and scroll anchor are left alone, so closing the view brings the chat
   * back exactly as it was.
   */
  private renderScreenView(view: NonNullable<Frame["screen"]>): void {
    const rows = Math.max(4, this.size.rows);
    const maxWidth = Math.max(1, this.size.cols - 1);
    if (this.holdFrames()) {
      this.dirtyWhileBlocked = true;
      return;
    }
    const ellipsis = this.ellipsis();
    const screenLines: string[] = new Array<string>(rows).fill("");
    view.lines.slice(0, rows).forEach((line, i) => {
      screenLines[i] = this.formatScreenRow(
        truncateLine(this.displayLine(line), maxWidth, ellipsis),
      );
    });
    const cursor =
      view.cursor && view.cursor.row < rows
        ? { row: view.cursor.row, col: Math.min(Math.max(0, view.cursor.col), maxWidth - 1) }
        : null;
    this.paintScreen(rows, screenLines, cursor);
  }

  /** Writes the rows that differ from the last paint (all of them after a resize) and places the cursor. */
  private paintScreen(
    rows: number,
    screenLines: string[],
    cursor: { row: number; col: number } | null,
  ): void {
    const screenCursorRow = cursor ? cursor.row : rows - 1;
    const screenCursorCol = cursor ? cursor.col : 0;
    const visible = cursor !== null;

    // Painting: rows with no content are painted rows too, and a row rewrite needs no
    // erase first (every painted row runs to the right edge).
    const painted = this.painting();
    const blank = painted ? this.formatScreenRow([]) : "";
    const fullRepaint = this.resizedSinceRender || this.lastScreenLines.length !== rows;
    let buffer = "";
    if (fullRepaint) {
      this.resizedSinceRender = false;
      buffer = painted ? `${this.resolver.bgOpenFor("bg")}\x1b[H\x1b[2J` : "\x1b[H\x1b[2J";
      for (let r = 0; r < rows; r++) {
        const line = screenLines[r] || blank;
        if (line.length > 0) {
          buffer += `\x1b[${r + 1};1H${line}`;
        }
      }
    } else {
      for (let r = 0; r < rows; r++) {
        const next = screenLines[r] || blank;
        const before = this.lastScreenLines[r] || blank;
        if (next !== before) {
          buffer += `\x1b[${r + 1};1H${painted ? "" : "\x1b[2K"}${next}`;
        }
      }
    }
    if (painted && buffer.length > 0) buffer += "\x1b[0m";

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
   * The committed history laid out at `width`: blocks are rendered at that
   * width (cached per block, width, theme and version), plain lines are
   * wrapped. The result is kept between frames and extended with the lines
   * committed since, so a frame does not lay the whole history out again; a
   * different width, a theme change or an edited history rebuilds it (block
   * layouts that are still valid come from the cache).
   */
  private layoutHistory(committed: Line[], width: number): WrapState {
    let st = this.wrapState;
    let from = 0;
    if (
      st &&
      st.width === width &&
      st.unicode === this.caps.unicode &&
      st.themeVersion === this.themeVersion &&
      st.blockEdits === blockEditCount() &&
      committed.length >= st.refs.length &&
      st.refs.every((ref, i) => ref === committed[i])
    ) {
      from = st.refs.length;
    } else {
      st = {
        width,
        unicode: this.caps.unicode,
        themeVersion: this.themeVersion,
        blockEdits: blockEditCount(),
        refs: [],
        rows: [],
        segs: [],
        segByKey: new Map(),
      };
      this.wrapState = st;
    }
    for (let i = from; i < committed.length; i++) {
      const line = committed[i] as Line;
      st.refs.push(line);
      const block = blockOfLine(line);
      let key: object = line;
      let rows: Line[];
      if (block) {
        // The block's other stored lines are covered by its first one.
        if (st.segs[st.segs.length - 1]?.key === block) continue;
        key = block;
        rows = this.blockRows(block, width);
      } else {
        rows = this.layoutLine(line, width);
      }
      const seg: Seg = { key, start: st.rows.length, count: rows.length };
      for (const row of rows) st.rows.push(row);
      st.segs.push(seg);
      st.segByKey.set(key, seg);
    }
    return st;
  }

  /** One logical line as physical rows: converted for the terminal, split on newlines, wrapped. */
  private layoutLine(line: Line, width: number): Line[] {
    const out: Line[] = [];
    for (const row of splitLineOnNewlines(this.displayLine(line))) {
      if (row.length === 0 || lineWidth(row) <= width) out.push(row);
      else for (const wrapped of wrapRuns(row, width)) out.push(wrapped);
    }
    return out;
  }

  /** A block's rows at `width`, from the cache when it was laid out this way before. */
  private blockRows(block: HistoryBlock, width: number): Line[] {
    const key = `${width}|${this.caps.unicode}|${this.themeVersion}|${block.version}`;
    const cached = this.blockCache.get(block);
    if (cached && cached.key === key) return cached.rows;
    const ctx: RenderCtx = {
      width,
      rows: this.size.rows,
      theme: this.resolver.getTheme(),
      caps: this.caps,
    };
    let lines: Line[];
    try {
      lines = block.render(ctx);
    } catch (err) {
      // A block that cannot draw says so in its place; the rest of the history still shows.
      const why = err instanceof Error ? err.message : String(err);
      lines = [
        [{ text: `(could not draw this ${block.kind} block: ${why})`, style: "text.subtle" }],
      ];
    }
    const rows: Line[] = [];
    for (const line of lines) {
      for (const row of this.layoutLine(line, width)) rows.push(row);
    }
    this.blockCache.set(block, { key, rows });
    return rows;
  }

  /** The conversation as it was on screen, plus the final line, for normal scrollback. */
  private transcript(): string {
    const maxWidth = Math.max(1, this.size.cols - 1);
    const rows = this.layoutHistory(this.lastCommitted, maxWidth).rows;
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

  /** The last history rows, laid out at the current width, that fit in `budget` rows. */
  private committedTail(committed: Line[], budget: number): string {
    const rows = this.layoutHistory(committed, Math.max(1, this.size.cols - 1)).rows;
    return rows
      .slice(Math.max(0, rows.length - Math.max(0, budget)))
      .map((row) => `${this.formatRow(row)}\r\n`)
      .join("");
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
    const ellipsis = this.ellipsis();
    const lines: Line[] = [];
    let cursor: { row: number; col: number } | null = null;
    frame.live.forEach((line, i) => {
      if (frame.cursor && frame.cursor.row === i) {
        cursor = { row: lines.length, col: Math.min(Math.max(0, frame.cursor.col), maxWidth - 1) };
      }
      for (const row of splitLineOnNewlines(this.displayLine(line))) {
        lines.push(truncateLine(row, maxWidth, ellipsis));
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

  /** One fullscreen row: painted edge to edge on the theme background, or as a plain row. */
  private formatScreenRow(line: Line): string {
    if (!this.painting()) return this.formatRow(line);
    return this.resolver.formatPaintedLine(line, "bg");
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
      const ok = this.stdout.write(data) as boolean | undefined;
      // The terminal cannot keep up: hold the next frames (render() keeps the
      // latest one) until stdout drains, instead of queueing every frame in memory.
      if (ok === false && !this.backpressured && typeof this.stdout.once === "function") {
        this.backpressured = true;
        this.drainHandler = () => {
          this.drainHandler = undefined;
          this.backpressured = false;
          if (this.dirtyWhileBlocked && this.lastFrame && this.isStarted) {
            this.dirtyWhileBlocked = false;
            this.render(this.lastFrame);
          }
        };
        this.stdout.once("drain", this.drainHandler);
      }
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

  setKeyReports(on: boolean): boolean {
    this.keyReportsWanted = on;
    if (!on) {
      if (this.keyReportsOn && this.isStarted) this.write(KITTY_POP);
      this.keyReportsOn = false;
      return true;
    }
    if (this.keyReportsOn) return true;
    if (!this.isStarted || !this.caps.kittyKeyboard || this.termCaps.multiplexer === "screen") {
      return false;
    }
    this.keyReportsOn = true;
    this.write(KITTY_REPORT_PUSH);
    return true;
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
    if (this.stdout && this.resizeHandler && typeof this.stdout.off === "function") {
      this.stdout.off("resize", this.resizeHandler);
      this.resizeHandler = undefined;
    }
    if (this.sigwinchHandler) {
      process.off("SIGWINCH", this.sigwinchHandler);
      this.sigwinchHandler = undefined;
    }
    if (this.drainHandler) {
      this.stdout.off?.("drain", this.drainHandler);
      this.drainHandler = undefined;
    }
    this.backpressured = false;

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
      (this.keyReportsOn ? KITTY_POP : "") +
      (this.kittyPushed ? KITTY_POP : "") +
      (this.modifyOtherKeysOn ? MODIFY_OTHER_KEYS_OFF : "");
    if (this.mode === "fullscreen") {
      seq += `${this.mouseOn ? MOUSE_OFF : ""}${this.focusOn ? FOCUS_OFF : ""}${keyboardRestore}\x1b[?2004l\x1b[?7h\x1b[?25h\x1b[0m\x1b[?1049l${this.terminalBgSent ? "\x1b]111\x1b\\" : ""}`;
      // The alternate screen vanishes with its content: put the conversation
      // into normal scrollback so it is not lost (and the resume hint after it).
      if (this.stopReason !== "suspend") seq += this.transcript();
    } else {
      const rowsBelow = this.lastLiveLines.length - 1 - this.lastCursorRow;
      if (this.lastCursorRow >= 0 && rowsBelow > 0) seq += `\x1b[${rowsBelow}B`;
      // The terminal background (OSC 11) is set in inline mode too: put it back.
      seq += `${this.focusOn ? FOCUS_OFF : ""}${keyboardRestore}\x1b[?2004l\x1b[?7h\x1b[?25h\x1b[0m${this.terminalBgSent ? "\x1b]111\x1b\\" : ""}\r\n`;
      seq += this.finalLineRows(false);
    }
    this.keyReportsOn = false;
    this.terminalBgSent = false;
    this.write(seq);

    const stdin = this.stdin;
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

/** The item whose rows contain physical row `row` (binary search over the item list). */
function segAtRow(segs: Seg[], row: number): Seg | undefined {
  let lo = 0;
  let hi = segs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = segs[mid] as Seg;
    if (seg.start + seg.count <= row) lo = mid + 1;
    else if (seg.start > row) hi = mid - 1;
    else return seg;
  }
  return undefined;
}
