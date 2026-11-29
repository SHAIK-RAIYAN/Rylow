import process from "node:process";
import type { TerminalCaps } from "../caps/types.js";
import { ThemeResolver } from "../theme/resolver.js";
import { InputDecoder } from "./input.js";
import type {
  Frame,
  InputEvent,
  Line,
  Renderer,
  RendererCaps,
  RendererOptions,
} from "./interface.js";

/**
 * PlainRenderer: Plain non-VT output without cursor movements
 * Used for CI, piped output, dumb terminals, and screen readers
 */
export class PlainRenderer implements Renderer {
  readonly caps: RendererCaps;
  readonly size: { cols: number; rows: number };
  readonly screenReader: boolean;
  readonly reducedMotion: boolean;
  private stdout: NodeJS.WritableStream;
  private stdin?: NodeJS.ReadableStream | undefined;
  private inputHandler?: ((chunk: Buffer | string) => void) | undefined;
  private decoder?: InputDecoder | undefined;
  private resolver: ThemeResolver;
  private committedRenderedCount = 0;
  private lastLiveLines: Line[] = [];
  private lastAnnouncedText = "";
  private isStarted = false;
  private inputListeners = new Set<(ev: InputEvent) => void>();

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
      isTTY: false,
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

  async start(): Promise<void> {
    this.isStarted = true;
    this.committedRenderedCount = 0;
    this.lastLiveLines = [];

    if (this.stdin) {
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
  }

  render(frame: Frame): void {
    if (!this.isStarted) return;

    if (frame.committed.length < this.committedRenderedCount) {
      this.committedRenderedCount = 0;
    }
    const newCommitted = frame.committed.slice(this.committedRenderedCount);
    for (const line of newCommitted) {
      this.stdout.write(`${this.resolver.formatLine(line)}\n`);
    }
    this.committedRenderedCount = frame.committed.length;
    this.lastLiveLines = frame.live;

    // Screen reader accessibility: announce state changes in live region linearly
    if (this.screenReader && frame.live.length > 0) {
      const liveText = frame.live
        .map((l) => this.resolver.formatLine(l).trim())
        .filter(Boolean)
        .join(" ");

      if (liveText && liveText !== this.lastAnnouncedText) {
        this.lastAnnouncedText = liveText;
        this.stdout.write(`${liveText}\n`);
      }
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

  restoreTerminalSync(): void {
    if (!this.isStarted) return;
    this.isStarted = false;

    if (this.stdin && this.inputHandler) {
      this.stdin.off("data", this.inputHandler);
      this.inputHandler = undefined;
    }
    if (this.decoder) {
      this.decoder.dispose();
      this.decoder = undefined;
    }

    // Flush final live lines if any
    for (const line of this.lastLiveLines) {
      this.stdout.write(`${this.resolver.formatLine(line)}\n`);
    }
  }

  async stop(): Promise<void> {
    this.restoreTerminalSync();
  }
}
