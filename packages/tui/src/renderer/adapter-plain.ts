import process from "node:process";
import type { TerminalCaps } from "../caps/types.js";
import type { Frame, Line, Renderer, RendererCaps, RendererOptions } from "./interface.js";

function lineToString(line: Line): string {
  return line.map((span) => span.text).join("");
}

/**
 * PlainRenderer: Plain non-VT output without cursor movements
 * Used for CI, piped output, dumb terminals, and screen readers
 */
export class PlainRenderer implements Renderer {
  readonly caps: RendererCaps;
  readonly size: { cols: number; rows: number };
  private stdout: NodeJS.WritableStream;
  private committedRenderedCount = 0;
  private lastLiveLines: Line[] = [];
  private isStarted = false;

  constructor(caps: TerminalCaps, options: RendererOptions = {}) {
    this.caps = {
      synchronizedOutput: false,
      kittyKeyboard: false,
      bracketedPaste: false,
      hyperlinks: false,
      colorDepth: 0,
      unicode: caps.unicode,
    };
    this.stdout = options.stdout ?? process.stdout;
    this.size = {
      cols: options.cols ?? 80,
      rows: options.rows ?? 24,
    };
  }

  async start(): Promise<void> {
    this.isStarted = true;
    this.committedRenderedCount = 0;
    this.lastLiveLines = [];
  }

  render(frame: Frame): void {
    if (!this.isStarted) return;

    const newCommitted = frame.committed.slice(this.committedRenderedCount);
    for (const line of newCommitted) {
      this.stdout.write(`${lineToString(line)}\n`);
    }
    this.committedRenderedCount = frame.committed.length;
    this.lastLiveLines = frame.live;
  }

  enterOverlay(): void {}
  exitOverlay(): void {}
  onResize(): () => void {
    return () => {};
  }
  onInput(): () => void {
    return () => {};
  }

  async stop(): Promise<void> {
    if (!this.isStarted) return;
    this.isStarted = false;
    // Flush final live lines if any
    for (const line of this.lastLiveLines) {
      this.stdout.write(`${lineToString(line)}\n`);
    }
  }
}
