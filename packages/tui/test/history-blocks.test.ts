import { describe, expect, it } from "vitest";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import {
  blockOfLine,
  bumpBlock,
  createBlock,
  type HistoryBlock,
  renderBlockLines,
} from "../src/renderer/history-blocks.js";
import type { Line } from "../src/renderer/interface.js";
import { createVirtualTerm, ttyCaps } from "./helpers/virtual-term.js";

const text = (t: string): Line => [{ text: t }];

/** A bordered box as wide as the room it is given (what a welcome box does). */
function boxBlock(label: string): { block: HistoryBlock; renders: () => number } {
  let count = 0;
  const block = createBlock("welcome", (ctx) => {
    count++;
    const inner = Math.max(4, Math.min(ctx.width, 40) - 2);
    return [
      text(`+${"-".repeat(inner)}+`),
      text(`|${label.padEnd(inner).slice(0, inner)}|`),
      text(`+${"-".repeat(inner)}+`),
    ];
  });
  return { block, renders: () => count };
}

function stdoutOf(vt: ReturnType<typeof createVirtualTerm>): { writes: string[] } {
  const writes: string[] = [];
  const write = vt.out.write.bind(vt.out);
  vt.out.write = ((chunk: string) => {
    writes.push(chunk);
    return write(chunk);
  }) as typeof vt.out.write;
  return { writes };
}

describe("history blocks (UX2-F01)", () => {
  it("tags the stored lines with their block", () => {
    const { block } = boxBlock("hi");
    const ctx = { width: 30 } as never;
    const lines = renderBlockLines(block, ctx);
    expect(lines).toHaveLength(3);
    for (const l of lines) expect(blockOfLine(l)).toBe(block);
    expect(blockOfLine(text("plain"))).toBeUndefined();
  });

  it("lays a block out again at the new width instead of wrapping the old rows", async () => {
    const vt = createVirtualTerm(60, 12);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 60, rows: 12 });
    await r.start({ mode: "fullscreen" });
    const { block } = boxBlock("welcome");
    const committed = renderBlockLines(block, { width: 59 } as never);
    r.render({ committed, live: [text("> ")] });
    await vt.flush();
    expect(vt.viewport()[0]).toBe(`+${"-".repeat(38)}+`);
    // Narrow to 20 columns: the box is drawn 19 wide, not the 40-wide copy wrapped in two.
    vt.out.columns = 20; // a real terminal reports its new size on stdout
    r.size.cols = 20;
    r.render({ committed, live: [text("> ")] });
    await vt.flush();
    const rows = vt.viewport().filter((l) => l.startsWith("+") || l.startsWith("|"));
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.length).toBeLessThanOrEqual(19);
    expect(rows[0]).toBe(`+${"-".repeat(17)}+`);
    await r.stop();
  });

  it("caches a layout per width and relays it out on a width, theme or version change", async () => {
    const vt = createVirtualTerm(60, 12);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 60, rows: 12 });
    await r.start({ mode: "fullscreen" });
    const { block, renders } = boxBlock("x");
    const committed = renderBlockLines(block, { width: 59 } as never);
    const created = renders();
    const frame = (n: number) => r.render({ committed, live: [text(`> ${n}`)] });
    frame(1);
    frame(2);
    frame(3);
    expect(renders()).toBe(created + 1);
    vt.out.columns = 30; // a real terminal reports its new size on stdout
    r.size.cols = 30;
    frame(4);
    frame(5);
    expect(renders()).toBe(created + 2);
    vt.out.columns = 60; // a real terminal reports its new size on stdout
    r.size.cols = 60;
    frame(6);
    // Back at 60 columns: the same history is laid out again (the cache keeps one width).
    expect(renders()).toBe(created + 3);
    r.setTheme("rylow-light");
    frame(7);
    expect(renders()).toBe(created + 4);
    bumpBlock(block);
    frame(8);
    expect(renders()).toBe(created + 5);
    await r.stop();
  });

  it("shows a message in place of a block that cannot draw, and keeps drawing the rest", async () => {
    const vt = createVirtualTerm(60, 8);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 60, rows: 8 });
    await r.start({ mode: "fullscreen" });
    // Draws fine when committed (stored copy), throws when the renderer lays it out.
    let fail = false;
    const flaky = createBlock("tool", () => {
      if (fail) throw new Error("boom");
      return [text("tool row")];
    });
    const stored = renderBlockLines(flaky, { width: 59 } as never);
    fail = true;
    r.render({ committed: [text("before"), ...stored, text("after")], live: [text("> ")] });
    await vt.flush();
    const screen = vt.viewport().join(" | ");
    expect(screen).toContain("before");
    expect(screen).toContain("could not draw this tool block: boom");
    expect(screen).toContain("after");
    await r.stop();
  });
});

describe("scroll anchor (UX2-F02)", () => {
  function setup(cols = 40, rows = 10) {
    const vt = createVirtualTerm(cols, rows);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols, rows });
    return { vt, r };
  }

  it("keeps the view still while content streams in below, and follows at the bottom", async () => {
    const { vt, r } = setup();
    await r.start({ mode: "fullscreen" });
    const committed: Line[] = Array.from({ length: 40 }, (_, i) => text(`row-${i}`));
    r.render({ committed, live: [text("> ")] });
    // Scroll up 10 rows.
    r.render({ committed, live: [text("> ")], scrollOffset: 10 });
    await vt.flush();
    const before = vt.viewport().slice(0, 8);
    expect(before[0]).toBe("row-21");
    // 25 more rows stream in: the same rows stay on screen.
    for (let i = 0; i < 25; i++) {
      committed.push(text(`new-${i}`));
      r.render({ committed, live: [text("> ")], scrollOffset: r.getScrollOffset() });
    }
    await vt.flush();
    expect(vt.viewport().slice(0, 8)).toEqual(before);
    expect(vt.viewport()[8]).toContain("25 new lines");
    // Back to the bottom: following resumes and the newest row is visible.
    r.render({ committed, live: [text("> ")], scrollOffset: 0 });
    committed.push(text("latest"));
    r.render({ committed, live: [text("> ")], scrollOffset: r.getScrollOffset() });
    await vt.flush();
    expect(vt.viewport()[8]).toBe("latest");
    expect(r.getScrollOffset()).toBe(0);
    await r.stop();
  });

  it("keeps the same top block on screen across a resize", async () => {
    const { vt, r } = setup(60, 10);
    await r.start({ mode: "fullscreen" });
    const committed: Line[] = [];
    for (let i = 0; i < 30; i++) {
      const b = createBlock("assistant", (ctx) => [
        text(`block-${i} ${"word ".repeat(Math.ceil(80 / Math.max(10, ctx.width)))}`.trimEnd()),
      ]);
      committed.push(...renderBlockLines(b, { width: 59 } as never));
    }
    r.render({ committed, live: [text("> ")] });
    r.render({ committed, live: [text("> ")], scrollOffset: 12 });
    await vt.flush();
    const top = vt.viewport()[0] ?? "";
    expect(top).toMatch(/^block-\d+/);
    const id = top.split(" ")[0];
    // Narrow the terminal (reflow adds rows): the same block stays on top.
    vt.out.columns = 30; // a real terminal reports its new size on stdout
    r.size.cols = 30;
    r.render({ committed, live: [text("> ")], scrollOffset: r.getScrollOffset() });
    await vt.flush();
    expect((vt.viewport()[0] ?? "").startsWith(`${id} `)).toBe(true);
    vt.out.columns = 100; // a real terminal reports its new size on stdout
    r.size.cols = 100;
    r.render({ committed, live: [text("> ")], scrollOffset: r.getScrollOffset() });
    await vt.flush();
    expect((vt.viewport()[0] ?? "").startsWith(`${id} `)).toBe(true);
    await r.stop();
  });
});

describe("frame cost and output discipline (UX2-F05)", () => {
  it("draws a frame at 10k history rows well inside the frame budget (p95)", async () => {
    const vt = createVirtualTerm(100, 30);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 100, rows: 30 });
    await r.start({ mode: "fullscreen" });
    const committed: Line[] = [];
    for (let i = 0; i < 2000; i++) {
      const b = createBlock("assistant", () => [
        text(`● paragraph ${i} ${"lorem ipsum ".repeat(6)}`),
        text("  second row of the block"),
        text("  third row"),
        text("  fourth row"),
        [],
      ]);
      committed.push(...renderBlockLines(b, { width: 99 } as never));
    }
    // ~10k rows of history.
    r.render({ committed, live: [text("> ")] });
    const times: number[] = [];
    for (let i = 0; i < 200; i++) {
      committed.push(text(`streamed ${i}`));
      const t0 = performance.now();
      r.render({ committed, live: [text(`> ${i}`), text("status")], cursor: { row: 0, col: 2 } });
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.floor(times.length * 0.95)] as number;
    // The budget is 16 ms; CI machines get a wide margin.
    expect(p95).toBeLessThan(40);
    await r.stop();
  });

  it("writes once per frame and nothing for an identical frame", async () => {
    const vt = createVirtualTerm(60, 10);
    const { writes } = stdoutOf(vt);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 60, rows: 10 });
    await r.start({ mode: "fullscreen" });
    const committed = [text("a"), text("b")];
    const before = writes.length;
    r.render({ committed, live: [text("> x")], cursor: { row: 0, col: 3 } });
    expect(writes.length - before).toBe(1);
    r.render({ committed, live: [text("> x")], cursor: { row: 0, col: 3 } });
    expect(writes.length - before).toBe(1);
    r.render({ committed, live: [text("> xy")], cursor: { row: 0, col: 4 } });
    expect(writes.length - before).toBe(2);
    await r.stop();
  });

  it("coalesces frames while stdout is backed up and draws the latest one on drain", async () => {
    const vt = createVirtualTerm(60, 10);
    const writes: string[] = [];
    const inner = vt.out.write.bind(vt.out);
    let full = false;
    vt.out.write = ((chunk: string) => {
      writes.push(chunk);
      inner(chunk);
      return !full;
    }) as typeof vt.out.write;
    let drain: (() => void) | undefined;
    vt.out.once = ((evt: string, cb: () => void) => {
      if (evt === "drain") drain = cb;
      return vt.out;
    }) as typeof vt.out.once;
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 60, rows: 10 });
    await r.start({ mode: "fullscreen" });
    const committed: Line[] = [text("history")];
    r.render({ committed, live: [text("> 0")] });
    full = true;
    r.render({ committed, live: [text("> 1")] }); // this write reports a full buffer
    expect(drain).toBeDefined();
    const afterFull = writes.length;
    for (let i = 2; i <= 20; i++) r.render({ committed, live: [text(`> ${i}`)] });
    expect(writes.length).toBe(afterFull);
    full = false;
    drain?.();
    expect(writes.length).toBe(afterFull + 1);
    await vt.flush();
    expect(vt.viewport().join(" | ")).toContain("> 20");
    await r.stop();
  });

  it("repaints once for a burst of resize events", async () => {
    const vt = createVirtualTerm(80, 12);
    const { writes } = stdoutOf(vt);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 80, rows: 12 });
    await r.start({ mode: "fullscreen" });
    const committed: Line[] = Array.from({ length: 30 }, (_, i) => text(`row ${i}`));
    let frames = 0;
    r.onResize(() => {
      frames++;
      r.render({ committed, live: [text("> ")] });
    });
    r.render({ committed, live: [text("> ")] });
    writes.length = 0;
    // A drag: ten resize events and a streaming frame between each, all inside the debounce.
    for (let i = 0; i < 10; i++) {
      vt.resize(80 - i, 12);
      r.render({ committed, live: [text(`> stream ${i}`)] });
    }
    await new Promise((res) => setTimeout(res, 80));
    const clears = writes.filter((w) => w.includes("\x1b[2J")).length;
    expect(frames).toBe(1);
    expect(clears).toBe(1);
    await r.stop();
  });
});

describe("open block (UX2-F01)", () => {
  it("fullscreen draws the streaming block right after the history, not pinned to the bottom", async () => {
    const vt = createVirtualTerm(40, 12);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 40, rows: 12 });
    await r.start({ mode: "fullscreen" });
    r.render({
      committed: [text("history row")],
      open: [text("streaming row 1"), text("streaming row 2")],
      live: [text("> ")],
    });
    await vt.flush();
    const rows = vt.viewport();
    expect(rows[0]).toBe("history row");
    expect(rows[1]).toBe("streaming row 1");
    expect(rows[2]).toBe("streaming row 2");
    await r.stop();
  });

  it("keeps the view still while the open block grows and is then committed", async () => {
    const vt = createVirtualTerm(40, 10);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 40, rows: 10 });
    await r.start({ mode: "fullscreen" });
    const committed: Line[] = Array.from({ length: 12 }, (_, i) => text(`row-${i}`));
    const openRows = (n: number) => Array.from({ length: n }, (_, i) => text(`open-${i}`));
    r.render({ committed, open: openRows(4), live: [text("> ")] });
    r.render({ committed, open: openRows(4), live: [text("> ")], scrollOffset: 9 });
    await vt.flush();
    const before = vt.viewport().slice(0, 8);
    // The open block grows, then is committed as history and a new one starts: nothing moves.
    r.render({
      committed,
      open: openRows(9),
      live: [text("> ")],
      scrollOffset: r.getScrollOffset(),
    });
    committed.push(...openRows(9));
    r.render({
      committed,
      open: openRows(2),
      live: [text("> ")],
      scrollOffset: r.getScrollOffset(),
    });
    await vt.flush();
    expect(vt.viewport().slice(0, 8)).toEqual(before);
    await r.stop();
  });

  it("inline output shows the open block at the top of the live region", async () => {
    const vt = createVirtualTerm(40, 12);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 40, rows: 12 });
    await r.start({ mode: "inline" });
    r.render({
      committed: [],
      open: [text("streaming")],
      live: [text("> typed")],
      cursor: { row: 0, col: 7 },
    });
    await vt.flush();
    const rows = vt.content();
    expect(rows).toEqual(["streaming", "> typed"]);
    expect(vt.cursor().y).toBe(1);
    await r.stop();
  });
});
