import { describe, expect, it } from "vitest";
import { lineWidth } from "../src/components/utils.js";
import type { Line } from "../src/renderer/interface.js";
import { ThemeResolver } from "../src/theme/resolver.js";
import {
  renderWordmark,
  WORDMARK_COLUMNS,
  WORDMARK_MIN_COLUMNS,
  wordmarkText,
} from "../src/theme/wordmark.js";

const text = (lines: Line[]): string[] => lines.map((l) => l.map((s) => s.text).join(""));

describe("the RYLOW wordmark", () => {
  it("is four rows of half-block letters with a blank row below, at 120, 80 and 50 columns", () => {
    for (const cols of [120, 80, 49]) {
      const rows = text(renderWordmark({ cols, colorDepth: 24 }));
      expect(rows).toHaveLength(5);
      expect(rows[4]).toBe("");
      expect(rows.slice(0, 4)).toEqual(wordmarkText().map((r) => `  ${r}`));
      for (const row of rows) expect(row.length).toBeLessThanOrEqual(cols);
    }
    expect(WORDMARK_COLUMNS).toBeLessThan(WORDMARK_MIN_COLUMNS);
  });

  it("looks like RYLOW", () => {
    expect(wordmarkText().join("\n")).toBe(
      [
        "██▀▀▀█▄  ██   ██  ██       ▄█▀▀▀█▄  ██   ██",
        "██▄▄▄█▀   ▀█▄█▀   ██       ██   ██  ██ ▄ ██",
        "██ ▀█▄     ███    ██       ██   ██  ██▄█▄██",
        "▀▀   ▀▀    ▀▀▀    ▀▀▀▀▀▀▀   ▀▀▀▀▀    ▀▀ ▀▀ ",
      ].join("\n"),
    );
  });

  it("is one line (✻ Rylow) when the terminal is too narrow", () => {
    const narrow = renderWordmark({ cols: 39, colorDepth: 24 });
    expect(text(narrow)).toEqual(["✻ Rylow"]);
    expect(text(renderWordmark({ cols: 120, compact: true }))).toEqual(["✻ Rylow"]);
    expect(text(renderWordmark({ cols: 39, unicode: "ascii" }))).toEqual(["* Rylow"]);
  });

  it("is drawn with # in ASCII-only terminals", () => {
    const rows = text(renderWordmark({ cols: 80, unicode: "ascii", colorDepth: 24 }));
    expect(rows).toHaveLength(5);
    for (const row of rows) expect(row).toMatch(/^[ #]*$/);
    expect(rows[0]).toContain("#");
  });

  it("runs from the accent to the second accent in truecolor, in about 17 color bands", () => {
    const lines = renderWordmark({ cols: 80, colorDepth: 24 });
    const first = lines[0] as Line;
    expect(first.length).toBeLessThanOrEqual(18);
    expect(first.length).toBeGreaterThan(8);
    expect(first.every((s) => s.style?.startsWith("mix:accent>accent.secondary@"))).toBe(true);
    const r = new ThemeResolver({ theme: "catppuccin-mocha", colorDepth: 24 });
    const out = r.formatLine(first);
    const colors = [...out.matchAll(/38;2;(\d+);(\d+);(\d+)/g)].map((m) => m.slice(1).map(Number));
    // Left end is the accent (mocha: mauve), right end the second accent (blue).
    const accent = r.resolveStyle("accent")?.fg as string;
    const accent2 = r.resolveStyle("accent.secondary")?.fg as string;
    const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    expect(colors[0]).toEqual(rgb(accent));
    expect(colors.at(-1)).toEqual(rgb(accent2));
    expect(new Set(colors.map((c) => c.join(","))).size).toBeGreaterThan(8);
  });

  it("is the solid accent at 256 and 16 colors, and plain without colors", () => {
    for (const depth of [8, 4] as const) {
      for (const line of renderWordmark({ cols: 80, colorDepth: depth }).slice(0, 4)) {
        expect(line).toHaveLength(1);
        expect(line[0]?.style).toBe("accent");
      }
    }
    const none = new ThemeResolver({ theme: "nord", colorDepth: 0 });
    const painted = renderWordmark({ cols: 80, colorDepth: 0 }).map((l) => none.formatLine(l));
    expect(painted.join("\n")).not.toContain("\x1b[");
    expect(painted[0]).toContain("█");
  });

  it("reveals left to right without changing the layout", () => {
    const widths = (reveal: number) =>
      renderWordmark({ cols: 80, colorDepth: 24, reveal }).map((l) => lineWidth(l));
    expect(widths(0)).toEqual(widths(1));
    const half = text(renderWordmark({ cols: 80, colorDepth: 24, reveal: 0.5 }))[0] as string;
    const full = text(renderWordmark({ cols: 80, colorDepth: 24 }))[0] as string;
    expect(half.slice(0, 20)).toBe(full.slice(0, 20));
    expect(half.slice(30).trim()).toBe("");
    expect(text(renderWordmark({ cols: 80, colorDepth: 24, reveal: 0 }))[0]?.trim()).toBe("");
  });
});
