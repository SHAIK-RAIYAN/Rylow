import headless from "@xterm/headless";

const Terminal = (headless as unknown as { Terminal?: typeof headless.Terminal }).Terminal ?? headless;

export function createVirtualTerm(cols = 80, rows = 24) {
  const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 1000 });
  const out = {
    columns: cols,
    rows,
    isTTY: true,
    write: (s: string) => {
      term.write(s);
      return true;
    },
    on() {},
    off() {},
    once() {},
  };
  const flush = () => new Promise<void>((r) => term.write("", r));
  const screen = () => {
    const b = term.buffer.active;
    return Array.from({ length: b.length }, (_, i) => b.getLine(i)!.translateToString(true));
  };
  return {
    term,
    out,
    flush,
    screen,
    resize: (c: number, r: number) => {
      term.resize(c, r);
      out.columns = c;
      out.rows = r;
    },
  };
}
