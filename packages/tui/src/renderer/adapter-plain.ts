import process from "node:process";
import type { TerminalCaps } from "../caps/types.js";
import { splitLineOnNewlines } from "../components/utils.js";
import { lineToAscii } from "../theme/ascii.js";
import { ThemeResolver } from "../theme/resolver.js";
import type { Theme } from "../theme/tokens.js";
import { InputDecoder } from "./input.js";
import {
  type Frame,
  type InputEvent,
  type Line,
  openIntoLive,
  type Renderer,
  type RendererCaps,
  type RendererOptions,
} from "./interface.js";

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ANSI SGR escapes
const SGR = /\x1b\[[0-9;:]*m/g;

/** A streaming line that only grew is announced at most this often. */
const GROWTH_ANNOUNCE_MS = 300;
/** How many announced rows are remembered to avoid repeating them when they are committed. */
const ANNOUNCED_MEMORY = 400;
/** Spinner glyph at the start of a ticking row, and the elapsed times in it. */
const SPINNER_PREFIX = /^[⠀-⣿✻✶✳✽·*|/\\-]\s+/u;
const ELAPSED = /\d+(?:\.\d+)?\s?(?:ms|s|m|h)\b/g;

/**
 * Key that ignores what changes every tick (spinner glyph, elapsed time), so a
 * ticking "Working... (12s)" row is announced once, not once per second.
 */
function stableKey(row: string): string {
  // Only a spinner row ticks; other rows keep their numbers ("retry in 5s" vs "3s").
  if (!SPINNER_PREFIX.test(row)) return row;
  return row.replace(SPINNER_PREFIX, "").replace(ELAPSED, "#");
}

/**
 * PlainRenderer: linear text output with no cursor movement.
 * Used for --plain, CI, piped output, dumb terminals and screen readers.
 *
 * Input is line based: the terminal keeps line editing and echo (cooked
 * mode), so Enter delivers a whole line and nothing is hidden from a screen
 * reader. The live region (streaming text, approval cards, the prompt) is
 * printed as lines when it changes, never redrawn.
 */
export class PlainRenderer implements Renderer {
  readonly caps: RendererCaps;
  readonly size: { cols: number; rows: number };
  readonly screenReader: boolean;
  readonly reducedMotion: boolean;
  private stdout: NodeJS.WritableStream;
  private stdin?: NodeJS.ReadableStream | undefined;
  private inputHandler?: ((chunk: Buffer | string) => void) | undefined;
  private endHandler?: (() => void) | undefined;
  /** One decoder for the whole session: pastes and escape sequences span chunks. */
  private decoder?: InputDecoder | undefined;
  private resolver: ThemeResolver;
  private committedRenderedCount = 0;
  /** Live rows as last announced (text that was printed, or the baseline for growth). */
  private announced: string[] = [];
  private announcedMemory: string[] = [];
  private announcedSet = new Set<string>();
  private lastRows: string[] = [];
  private lastCursorCol = -1;
  private lastAnnounceAt = 0;
  private growthTimer: ReturnType<typeof setTimeout> | undefined;
  private isStarted = false;
  private inputListeners = new Set<(ev: InputEvent) => void>();
  private eofListeners = new Set<() => void>();
  private finalLine: string | null = null;

  constructor(caps: TerminalCaps, options: RendererOptions = {}) {
    this.screenReader = Boolean(options.screenReader);
    this.reducedMotion = Boolean(options.reducedMotion);
    this.caps = {
      synchronizedOutput: false,
      kittyKeyboard: false,
      bracketedPaste: false,
      hyperlinks: false,
      colorDepth: 0,
      unicode: caps.unicode,
    };
    this.stdout = options.stdout ?? process.stdout;
    this.stdin = options.stdin;
    this.resolver = new ThemeResolver({
      theme: options.theme,
      colorDepth: 0,
      unicode: this.caps.unicode,
    });
    this.size = {
      cols: options.cols ?? 80,
      rows: options.rows ?? 24,
    };
  }

  getResolver(): ThemeResolver {
    return this.resolver;
  }

  setTheme(theme: string | Theme): void {
    this.resolver.setTheme(theme);
  }

  setFinalLine(text: string | null): void {
    this.finalLine = text;
  }

  getMaxScroll(): number {
    return 0;
  }

  /** Linear output has no focus tracking: always focused. */
  isFocused(): boolean {
    return true;
  }

  /** Linear output never rings or pops notifications. */
  notify(_text: string): void {}

  dispatchInput(ev: InputEvent): void {
    for (const listener of this.inputListeners) {
      try {
        listener(ev);
      } catch {
        // ignore listener errors
      }
    }
  }

  async start(): Promise<void> {
    if (this.isStarted) return;
    this.isStarted = true;
    this.committedRenderedCount = 0;
    this.announced = [];
    this.announcedMemory = [];
    this.announcedSet.clear();
    this.lastRows = [];
    this.lastCursorCol = -1;

    if (this.stdin) {
      const decoder = new InputDecoder({
        lineMode: true,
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
      try {
        this.stdin.resume();
      } catch {
        // stream already closed
      }
    }
  }

  render(input: Frame): void {
    if (!this.isStarted) return;
    const frame = openIntoLive(input);

    // The committed array was replaced by a shorter one (e.g. a reset): start over.
    if (frame.committed.length < this.committedRenderedCount) this.committedRenderedCount = 0;
    const newCommitted = frame.committed.slice(this.committedRenderedCount);
    for (const line of newCommitted) {
      for (const row of this.rows(line)) {
        // Already read out while it was streaming in the live region (once each).
        if (row.trim() !== "" && this.announcedSet.delete(row)) continue;
        this.print(row);
      }
    }
    this.committedRenderedCount = frame.committed.length;

    // The live region (streaming text, approval cards, the prompt) is printed
    // as lines when it changes, for screen readers and plain terminals alike.
    const live: string[] = [];
    let cursorRow = -1;
    frame.live.forEach((line, i) => {
      if (frame.cursor && frame.cursor.row === i) cursorRow = live.length;
      for (const row of this.rows(line)) live.push(row);
    });
    this.announce(live, cursorRow, frame.cursor?.col ?? -1, false);
  }

  /** One Line as sanitized plain rows (no escapes, no raw newlines, ASCII if asked). */
  private rows(line: Line): string[] {
    const clean = this.caps.unicode === "ascii" ? lineToAscii(line) : line;
    // Sanitizing keeps SGR color codes; plain output carries no escapes at all.
    return splitLineOnNewlines(clean).map((row) =>
      this.resolver.formatLine(row).replace(SGR, "").trimEnd(),
    );
  }

  private print(text: string): void {
    try {
      this.stdout.write(`${text}\n`);
    } catch {
      // stream closed
    }
  }

  private remember(row: string): void {
    if (row === "" || this.announcedSet.has(row)) return;
    this.announcedSet.add(row);
    this.announcedMemory.push(row);
    if (this.announcedMemory.length > ANNOUNCED_MEMORY) {
      const old = this.announcedMemory.shift();
      if (old !== undefined) this.announcedSet.delete(old);
    }
  }

  /**
   * Prints the live rows that changed since the last call. Rows that only
   * ticked (spinner, elapsed time) are skipped, a row that only grew prints
   * just its new text (at most every GROWTH_ANNOUNCE_MS), and the composer row
   * is printed as a prompt but never while the user is typing in it.
   */
  private announce(rows: string[], cursorRow: number, cursorCol: number, force: boolean): void {
    this.lastRows = rows;
    const prev = this.announced;
    const prevKeys = new Set(prev.map(stableKey));
    const next = rows.slice();
    const out: string[] = [];
    let deferred = false;
    const now = Date.now();

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] as string;
      if (i === cursorRow) {
        // Typing moves the cursor right on the same row: the terminal echoes it.
        const typing = this.lastCursorCol >= 0 && cursorCol > this.lastCursorCol;
        const moved =
          this.lastCursorCol < 0 ||
          cursorCol !== this.lastCursorCol ||
          stableKey(row) !== stableKey(prev[i] ?? "");
        if (!typing && moved && row.trim() !== "") out.push(row);
        next[i] = row;
        continue;
      }
      const old = prev[i];
      if (old !== undefined && stableKey(row) === stableKey(old)) {
        next[i] = old;
        continue;
      }
      // Plain output piped to a log: wait until a changing row settles, so a
      // streaming reply is not printed as fragments (it prints once when
      // stable or committed). Rows next to the prompt (cursor shown) and screen
      // readers get it at once.
      if (!this.screenReader && !force && cursorRow < 0 && row.trim() !== "") {
        deferred = true;
        next[i] = old ?? "";
        continue;
      }
      if (old !== undefined && old !== "" && row.startsWith(old)) {
        if (!force && now - this.lastAnnounceAt < GROWTH_ANNOUNCE_MS) {
          deferred = true;
          next[i] = old;
          continue;
        }
        const added = row.slice(old.length).trim();
        if (added) out.push(added);
        continue;
      }
      if (row.trim() === "" || prevKeys.has(stableKey(row))) continue;
      out.push(row);
    }

    this.announced = next;
    this.lastCursorCol = cursorRow >= 0 ? cursorCol : -1;
    for (const row of out) {
      this.print(row);
      this.remember(row);
    }
    for (const row of next) this.remember(row);
    if (out.length > 0) this.lastAnnounceAt = now;

    if (this.growthTimer) {
      clearTimeout(this.growthTimer);
      this.growthTimer = undefined;
    }
    if (deferred) {
      this.growthTimer = setTimeout(() => {
        this.growthTimer = undefined;
        if (this.isStarted) this.announce(this.lastRows, cursorRow, cursorCol, true);
      }, GROWTH_ANNOUNCE_MS);
      this.growthTimer.unref?.();
    }
  }

  enterOverlay(): void {}
  exitOverlay(): void {}
  onResize(): () => void {
    return () => {};
  }

  onInput(cb: (ev: InputEvent) => void): () => void {
    this.inputListeners.add(cb);
    return () => this.inputListeners.delete(cb);
  }

  onEof(cb: () => void): () => void {
    this.eofListeners.add(cb);
    return () => this.eofListeners.delete(cb);
  }

  async stop(reason?: "exit" | "crash" | "suspend"): Promise<void> {
    this.restoreTerminalSync(reason);
  }

  /** Detaches input and releases stdin so the process can exit; idempotent. */
  restoreTerminalSync(reason?: "exit" | "crash" | "suspend"): void {
    if (!this.isStarted) return;
    // Announce text that was held back while it streamed.
    if (this.growthTimer) {
      clearTimeout(this.growthTimer);
      this.growthTimer = undefined;
      this.announce(this.lastRows, -1, -1, true);
    }
    this.isStarted = false;

    if (this.stdin) {
      if (this.inputHandler) this.stdin.off("data", this.inputHandler);
      if (this.endHandler) this.stdin.off("end", this.endHandler);
      this.inputHandler = undefined;
      this.endHandler = undefined;
      try {
        this.stdin.pause();
      } catch {
        // stream already closed
      }
    }
    this.decoder?.dispose();
    this.decoder = undefined;

    if (this.finalLine && reason !== "suspend") {
      for (const row of this.rows([{ text: this.finalLine }])) this.print(row);
    }
  }
}
