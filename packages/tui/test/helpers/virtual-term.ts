import { EventEmitter } from "node:events";
import xterm from "@xterm/headless";
import type { TerminalCaps } from "../../src/caps/types.js";

const { Terminal } = xterm;

/**
 * A headless xterm.js terminal wired to a fake stdout, so renderer tests can
 * assert on what a real terminal would show (wrapping, scrollback, cursor
 * clamping and reflow on resize) instead of on raw escape strings.
 */
export function createVirtualTerm(cols = 80, rows = 24) {
  const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 1000 });
  const events = new EventEmitter();
  const out = {
    columns: cols,
    rows,
    isTTY: true,
    write: (s: string) => {
      term.write(s);
      return true;
    },
    on: (evt: string, cb: (...args: unknown[]) => void) => {
      events.on(evt, cb);
      return out;
    },
    off: (evt: string, cb: (...args: unknown[]) => void) => {
      events.off(evt, cb);
      return out;
    },
    once: (evt: string, cb: (...args: unknown[]) => void) => {
      events.once(evt, cb);
      return out;
    },
  };
  /** Resolves once every write so far has been parsed. */
  const flush = () => new Promise<void>((r) => term.write("", r));
  /** Every buffer row (scrollback + viewport), right-trimmed. */
  const screen = () => {
    const b = term.buffer.active;
    return Array.from({ length: b.length }, (_, i) => b.getLine(i)?.translateToString(true) ?? "");
  };
  /** Only the visible viewport rows, right-trimmed. */
  const viewport = () => {
    const b = term.buffer.active;
    return Array.from(
      { length: term.rows },
      (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) ?? "",
    );
  };
  /** Screen rows with trailing empty rows removed. */
  const content = () => {
    const s = screen();
    while (s.length > 0 && s[s.length - 1] === "") s.pop();
    return s;
  };
  const cursor = () => ({ x: term.buffer.active.cursorX, y: term.buffer.active.cursorY });
  /** Resizes the terminal (xterm reflows) and fires the stdout "resize" event. */
  const resize = (c: number, r: number) => {
    term.resize(c, r);
    out.columns = c;
    out.rows = r;
    events.emit("resize");
  };
  return {
    term,
    out: out as typeof out & NodeJS.WritableStream,
    flush,
    screen,
    viewport,
    content,
    cursor,
    resize,
  };
}

/** Capabilities of a plain modern TTY with no optional protocols. */
export function ttyCaps(overrides: Partial<TerminalCaps> = {}): TerminalCaps {
  return {
    isTTY: true,
    colorDepth: 0,
    kittyKeyboard: false,
    synchronizedOutput: false,
    bracketedPaste: false,
    hyperlinks: false,
    unicode: "full",
    multiplexer: null,
    remote: false,
    terminal: { source: "unknown" },
    ...overrides,
  };
}
