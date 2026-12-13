import { describe, expect, it } from "vitest";
import { PiTuiRenderer } from "../src/renderer/adapter-pitui.js";
import { PlainRenderer } from "../src/renderer/adapter-plain.js";
import type { Line } from "../src/renderer/interface.js";
import { createVirtualTerm, ttyCaps } from "./helpers/virtual-term.js";

const lines = (prefix: string, n: number): Line[] =>
  Array.from({ length: n }, (_, i) => [{ text: `${prefix}${i}` }]);

async function setup(cols = 80, rows = 24) {
  const vt = createVirtualTerm(cols, rows);
  const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols, rows });
  await r.start();
  return { vt, r };
}

describe("PiTuiRenderer on a virtual terminal", () => {
  it("shrinking the live region by many lines leaves no stale rows (P05-T01)", async () => {
    const { vt, r } = await setup();
    const committed: Line[] = [[{ text: "HEADER" }]];
    for (let round = 0; round < 5; round++) {
      r.render({ committed, live: lines("tall", 9) });
      r.render({ committed, live: lines("short", 3), cursor: { row: 1, col: 2 } });
    }
    await vt.flush();
    expect(vt.content()).toEqual(["HEADER", "short0", "short1", "short2"]);
  });
});

describe("live lines are clipped to the terminal width (P05-T02)", () => {
  it("a 200-character live line then a 1-line frame leaves no leftover rows", async () => {
    const { vt, r } = await setup(40, 10);
    r.render({ committed: [[{ text: "HEADER" }]], live: [[{ text: "x".repeat(200) }]] });
    await vt.flush();
    const wide = vt.content();
    expect(wide).toHaveLength(2);
    expect(wide[1]).toBe(`${"x".repeat(38)}…`);
    r.render({ committed: [[{ text: "HEADER" }]], live: [[{ text: "short" }]] });
    await vt.flush();
    expect(vt.content()).toEqual(["HEADER", "short"]);
  });

  it("splits newlines inside spans, expands tabs and strips control characters", async () => {
    const { vt, r } = await setup(40, 10);
    r.render({
      committed: [],
      live: [[{ text: "a\nb\r\nc\td\x07\x1b[2Je" }], [{ text: "last" }]],
      cursor: { row: 1, col: 0 },
    });
    await vt.flush();
    expect(vt.content()).toEqual(["a", "b", "c    de", "last"]);
    // The cursor row is remapped to the row "last" ended up on.
    expect(vt.cursor().y).toBe(3);
  });
});

describe("live region taller than the screen (P05-T03 safety net)", () => {
  it("draws only the last rows - 1 rows and never leaks frames into scrollback", async () => {
    const { vt, r } = await setup(40, 10);
    for (let n = 20; n <= 25; n++) {
      r.render({ committed: [[{ text: "HEADER" }]], live: lines("row", n) });
    }
    await vt.flush();
    expect(vt.content()).toEqual([
      "HEADER",
      ...lines("row", 25)
        .slice(-9)
        .map((l) => l[0]?.text),
    ]);
  });
});

describe("resize redraws without ghosts (P05-T04)", () => {
  const box = (w: number): Line[] => [
    [{ text: `╭${"─".repeat(w - 2)}╮` }],
    [{ text: `│ > hi${" ".repeat(w - 7)}│` }],
    [{ text: `╰${"─".repeat(w - 2)}╯` }],
    [{ text: "" }],
    [{ text: `status ${"=".repeat(w - 8)}` }],
  ];
  const settle = () => new Promise((r) => setTimeout(r, 60));

  for (const [from, to] of [
    [100, 60],
    [100, 35],
    [60, 100],
  ] as const) {
    it(`a ${from}-column frame resized to ${to} columns shows exactly one composer box`, async () => {
      const { vt, r } = await setup(from + 1, 24);
      let resized = 0;
      r.onResize(() => {
        resized++;
        r.render({
          committed: [[{ text: "HEADER" }]],
          live: box(Math.min(to, 100) - 1),
          cursor: { row: 1, col: 6 },
        });
      });
      r.render({ committed: [[{ text: "HEADER" }]], live: box(from), cursor: { row: 1, col: 6 } });
      await vt.flush();
      vt.resize(to, 24);
      vt.resize(to, 24); // a drag produces several events; they redraw once
      await settle();
      await vt.flush();
      expect(resized).toBe(1);
      const screen = vt.viewport();
      expect(screen.filter((row) => row.startsWith("╭"))).toHaveLength(1);
      expect(screen.filter((row) => row.startsWith("status"))).toHaveLength(1);
      expect(screen[0]).toBe("HEADER");
      // The cursor is back inside the composer row.
      expect(vt.viewport()[vt.cursor().y]).toContain("> hi");
      await r.stop();
    });
  }
});

describe("committed array resets (P05-T05)", () => {
  it("PiTuiRenderer writes a shorter replacement committed array", async () => {
    const { vt, r } = await setup(40, 24);
    r.render({ committed: lines("old", 10), live: [[{ text: "live" }]] });
    r.render({ committed: [[{ text: "x" }]], live: [[{ text: "live" }]] });
    await vt.flush();
    expect(vt.content().slice(-2)).toEqual(["x", "live"]);
  });

  it("PlainRenderer writes a shorter replacement committed array", async () => {
    let out = "";
    const r = new PlainRenderer(ttyCaps(), {
      stdout: {
        write: (s: string) => {
          out += s;
          return true;
        },
      } as unknown as NodeJS.WritableStream,
    });
    await r.start();
    r.render({ committed: lines("old", 10), live: [] });
    r.render({ committed: [[{ text: "x" }]], live: [] });
    expect(out.endsWith("old9\nx\n")).toBe(true);
  });
});

describe("stop() leaves the shell below the live region (P05-T08)", () => {
  it("the next shell output does not overwrite the status line", async () => {
    const { vt, r } = await setup(40, 24);
    r.render({ committed: [], live: lines("live", 4), cursor: { row: 1, col: 3 } });
    await r.stop();
    vt.out.write("PROMPT$");
    await vt.flush();
    expect(vt.content()).toEqual(["live0", "live1", "live2", "live3", "PROMPT$"]);
    // Idempotent: a later restore writes nothing.
    r.restoreTerminalSync();
    await vt.flush();
    expect(vt.content()).toEqual(["live0", "live1", "live2", "live3", "PROMPT$"]);
  });
});
