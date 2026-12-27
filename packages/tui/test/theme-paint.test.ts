import { describe, expect, it } from "vitest";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import type { Frame, Line } from "../src/renderer/interface.js";
import { parseHex } from "../src/theme/palette.js";
import { ThemeResolver } from "../src/theme/resolver.js";
import { getTheme } from "../src/theme/themes/index.js";
import { createVirtualTerm, ttyCaps } from "./helpers/virtual-term.js";

const COLS = 40;
const ROWS = 10;

function frame(extra = ""): Frame {
  const committed: Line[] = [
    [{ text: "Welcome to Rylow", style: "accent" }],
    [],
    [{ text: `› hello${extra}`, style: "text" }],
    [{ text: "  plain text with no style at all" }],
  ];
  return {
    committed,
    live: [
      [{ text: "╭──────────────╮", style: "border" }],
      [{ text: "│ › ask        │", style: "prompt.text" }],
      [{ text: "╰──────────────╯", style: "border" }],
      [{ text: " model  ask ", style: "status.text+status.bg" }],
    ],
    cursor: { row: 1, col: 4 },
  };
}

/** Every cell of the viewport as its background: "default", or the RGB number. */
function backgrounds(vt: ReturnType<typeof createVirtualTerm>): (string | number)[][] {
  const b = vt.term.buffer.active;
  const out: (string | number)[][] = [];
  for (let y = 0; y < vt.term.rows; y++) {
    const line = b.getLine(b.viewportY + y);
    const row: (string | number)[] = [];
    for (let x = 0; x < vt.term.cols; x++) {
      const cell = line?.getCell(x);
      row.push(!cell || cell.isBgDefault() ? "default" : cell.getBgColor());
    }
    out.push(row);
  }
  return out;
}

/** The chat rows (all but the status line, which has its own panel color) have no background. */
function unpaintedChat(vt: ReturnType<typeof createVirtualTerm>): boolean {
  return backgrounds(vt)
    .slice(0, ROWS - 1)
    .flat()
    .every((v) => v === "default");
}

function rgbNumber(hex: string): number {
  const c = parseHex(hex) as { r: number; g: number; b: number };
  return (c.r << 16) | (c.g << 8) | c.b;
}

async function start(
  theme: string,
  opts: { paint: boolean; depth?: 0 | 4 | 8 | 24; mode?: "fullscreen" | "inline" },
) {
  const vt = createVirtualTerm(COLS, ROWS);
  let raw = "";
  const write = vt.out.write.bind(vt.out);
  vt.out.write = ((chunk: string) => {
    raw += chunk;
    return write(chunk);
  }) as typeof vt.out.write;
  const r = new PiTuiRenderer(ttyCaps({ colorDepth: opts.depth ?? 24 }), {
    stdout: vt.out,
    cols: COLS,
    rows: ROWS,
    theme,
    paintBackground: opts.paint,
  });
  await r.start({ mode: opts.mode ?? "fullscreen" });
  return { vt, r, raw: () => raw, clear: () => (raw = "") };
}

describe("fullscreen background painting", () => {
  it("paints every cell (chat, gaps, composer, status line, last column) with the theme background", async () => {
    const theme = getTheme("catppuccin-latte");
    const bg = rgbNumber("#eff1f5");
    const panel = rgbNumber("#e6e9ef");
    const { vt, r } = await start("catppuccin-latte", { paint: true });
    r.render(frame());
    await vt.flush();
    const cells = backgrounds(vt);
    expect(theme.tokens.bg?.bg).toBe("#eff1f5");
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const v = cells[y]?.[x];
        expect(v, `cell ${x},${y}`).not.toBe("default");
        expect([bg, panel], `cell ${x},${y}`).toContain(v);
      }
    }
    // The status line carries its own panel color to the right edge, the chat the base color.
    expect(cells[ROWS - 1]?.[COLS - 1]).toBe(panel);
    expect(cells[0]?.[COLS - 1]).toBe(bg);
    expect(cells[5]?.[0]).toBe(bg);
    await r.stop("exit");
  });

  it("repaints cleanly on a theme change and sends little for a small change", async () => {
    const { vt, r, raw, clear } = await start("dracula", { paint: true });
    r.render(frame());
    await vt.flush();
    const first = raw().length;
    clear();
    r.render(frame(" and more"));
    await vt.flush();
    const delta = raw().length;
    // One text row rewrote: far less than the first full paint, no per-cell padding.
    expect(delta).toBeLessThan(first / 4);
    expect(delta).toBeLessThan(200);
    expect(raw()).not.toMatch(/ {20}/);

    r.setTheme("gruvbox-light");
    r.render(frame(" and more"));
    await vt.flush();
    const want = rgbNumber("#fbf1c7");
    expect(backgrounds(vt)[0]?.[COLS - 1]).toBe(want);
    await r.stop("exit");
  });

  it("is off when paintBackground is off, at color depth 0, and inline", async () => {
    const off = await start("catppuccin-latte", { paint: false });
    off.r.render(frame());
    await off.vt.flush();
    expect(unpaintedChat(off.vt)).toBe(true);
    await off.r.stop("exit");

    const nocolor = await start("catppuccin-latte", { paint: true, depth: 0 });
    nocolor.r.render(frame());
    await nocolor.vt.flush();
    expect(nocolor.raw()).not.toContain("48;");
    await nocolor.r.stop("exit");

    const inline = await start("catppuccin-latte", { paint: true, mode: "inline" });
    inline.r.render(frame());
    await inline.vt.flush();
    expect(inline.raw()).not.toContain("48;2;239;241;245");
    expect(inline.raw()).not.toContain("\x1b[K");
    await inline.r.stop("exit");
  });

  it("turns on and off at run time", async () => {
    const { vt, r } = await start("nord", { paint: false });
    r.render(frame());
    await vt.flush();
    expect(unpaintedChat(vt)).toBe(true);
    r.setPaintBackground(true);
    await vt.flush();
    expect(
      backgrounds(vt)
        .flat()
        .some((v) => v === rgbNumber("#2e3440")),
    ).toBe(true);
    expect(
      backgrounds(vt)
        .flat()
        .every((v) => v !== "default"),
    ).toBe(true);
    r.setPaintBackground(false);
    await vt.flush();
    expect(unpaintedChat(vt)).toBe(true);
    await r.stop("exit");
  });

  it("restores the terminal on exit: attributes reset before leaving the alternate screen, none left over", async () => {
    const { vt, r, raw, clear } = await start("catppuccin-latte", { paint: true });
    r.setFinalLine("resume with rylow --resume");
    r.render(frame());
    await vt.flush();
    clear();
    await r.stop("exit");
    await vt.flush();
    const out = raw();
    expect(out).toContain("\x1b[0m\x1b[?1049l");
    // The transcript printed to normal scrollback carries no background.
    const afterAlt = out.slice(out.indexOf("\x1b[?1049l"));
    expect(afterAlt).not.toContain("48;2;239;241;245");
    expect(afterAlt).not.toContain("48;2;230;233;239");
    // After exit the active attributes are the default ones.
    const cursorCell = vt.term.buffer.active.getLine(
      vt.term.buffer.active.cursorY + vt.term.buffer.active.viewportY,
    );
    expect(cursorCell?.getCell(0)?.isBgDefault() ?? true).toBe(true);
  });

  it("sets the terminal's own background (OSC 11) only when asked, and restores it (OSC 111)", async () => {
    const vt = createVirtualTerm(COLS, ROWS);
    let raw = "";
    const write = vt.out.write.bind(vt.out);
    vt.out.write = ((c: string) => {
      raw += c;
      return write(c);
    }) as typeof vt.out.write;
    const r = new PiTuiRenderer(ttyCaps({ colorDepth: 24 }), {
      stdout: vt.out,
      cols: COLS,
      rows: ROWS,
      theme: "nord",
      paintBackground: true,
      terminalBackground: true,
    });
    await r.start({ mode: "fullscreen" });
    expect(raw).toContain("\x1b]11;#2e3440\x1b\\");
    r.setTheme("catppuccin-latte");
    expect(raw).toContain("\x1b]11;#eff1f5\x1b\\");
    await r.stop("exit");
    expect(raw).toContain("\x1b]111\x1b\\");

    const plain = await start("nord", { paint: true });
    expect(plain.raw()).not.toContain("]11;");
    await plain.r.stop("exit");
  });
});

describe("ThemeResolver.formatPaintedLine", () => {
  it("sets the row background once, erases to the edge and gives unstyled text the theme text color", () => {
    const r = new ThemeResolver({ theme: "gruvbox-light", colorDepth: 24 });
    const out = r.formatPaintedLine([{ text: "plain" }, { text: "x", style: "accent" }]);
    expect(out.startsWith("\x1b[48;2;251;241;199m")).toBe(true);
    expect(out.endsWith("\x1b[K")).toBe(true);
    // Spans without a background of their own never repeat it.
    expect(out.split("\x1b[48;2;251;241;199m").length - 1).toBe(1);
    expect(out).toContain("38;2;");
    // Blank rows cost one background set plus the erase.
    expect(r.formatPaintedLine([])).toBe("\x1b[48;2;251;241;199m\x1b[K");
  });

  it("a span with its own background is followed by the row background again, and a last one runs to the edge", () => {
    const r = new ThemeResolver({ theme: "gruvbox-light", colorDepth: 24 });
    const row = "\x1b[48;2;251;241;199m";
    const mid = r.formatPaintedLine([{ text: "a", style: "prompt.chip" }, { text: "b" }]);
    expect(mid.split(row).length - 1).toBe(2);
    const last = r.formatPaintedLine([{ text: "a" }, { text: "b", style: "status.bg" }]);
    // The erase after the last span takes that span's panel color (f2e5bc), not the row's.
    expect(last).toContain("\x1b[48;2;242;229;188m\x1b[K");
  });

  it("falls back to the plain row without a background token or colors", () => {
    expect(
      new ThemeResolver({ theme: "rylow-mono", colorDepth: 24 }).formatPaintedLine([{ text: "a" }]),
    ).not.toContain("\x1b[K");
    expect(
      new ThemeResolver({ theme: "nord", colorDepth: 0 }).formatPaintedLine([{ text: "a" }]),
    ).toBe("a");
  });
});
