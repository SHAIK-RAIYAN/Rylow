import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/components/markdown.js";
import type { RenderCtx } from "../src/components/types.js";
import { linesToString, lineWidth } from "../src/components/utils.js";
import { getTheme } from "../src/theme/themes/index.js";

const ctx = (width: number): RenderCtx => ({
  width,
  theme: getTheme("rylow-dark"),
  caps: {
    colorDepth: 24,
    unicode: "full",
    kittyKeyboard: false,
    synchronizedOutput: false,
    bracketedPaste: false,
    hyperlinks: false,
  },
});

const TABLE = `Here is the comparison:

| Command | What it does | Risk |
|---|---|---|
| \`/model\` | Switch the active model mid-session | low |
| \`/compact\` | Summarize older turns to free context window space | medium |
| \`/undo\` | 撤销 the last file edits (日本語 テキスト) | high |
| \`${"a".repeat(60)}\` | very long unbreakable cell | low |

- a list item
  | k | v |
  |---|---|
  | one | two |

Done.`;

const WIDTHS = [200, 120, 100, 80, 70, 60, 50, 40, 30, 24, 20, 12];

describe("tables stay tables at every terminal width", () => {
  for (const width of WIDTHS) {
    it(`width ${width}: every row fits and columns line up`, () => {
      const lines = renderMarkdown(TABLE, ctx(width));
      for (const line of lines) expect(lineWidth(line)).toBeLessThanOrEqual(width - 1);

      const rows = linesToString(lines).split("\n");
      // Light separators only: never a box.
      expect(rows.some((r) => /[│┌┐└┘├┤┬┴┼]/.test(r.replace(/^│ /, "")))).toBe(false);
      const rules = rows.filter((r) => /^\s*─+(?:\s+─+)+\s*$/.test(r));
      if (width <= 30) {
        // Too narrow for columns: rows are stacked as "Header: value".
        expect(rows.some((r) => r.startsWith("Command: "))).toBe(true);
        expect(rows.some((r) => r.startsWith("Risk: "))).toBe(true);
        // Only the small table nested in the list still fits as columns.
        expect(rules.length).toBeLessThanOrEqual(1);
        return;
      }
      // One header rule per table (the top-level table and the one in the list).
      expect(rules).toHaveLength(2);
      // The header is bold and sits directly above its rule.
      const ruleIdx = rows.indexOf(rules[0] ?? "");
      expect(rows.slice(Math.max(0, ruleIdx - 3), ruleIdx).join(" ")).toContain("Command");
      // Every column starts at the same offset as its rule segment.
      const starts = [...(rules[0] ?? "").matchAll(/─+/g)].map((m) => m.index);
      for (const m of (rows[ruleIdx - 1] ?? "").matchAll(/\S+/g)) {
        expect(starts.some((s) => s === m.index) || (m.index ?? 0) > (starts[0] ?? 0)).toBe(true);
      }
    });
  }

  it("a streamed table never throws or overflows at any prefix", () => {
    for (const width of [80, 40]) {
      for (let i = 1; i <= TABLE.length; i += 7) {
        const lines = renderMarkdown(TABLE.slice(0, i), ctx(width));
        for (const line of lines) expect(lineWidth(line)).toBeLessThanOrEqual(width - 1);
      }
    }
  });

  it("wide rows are not cut: long cells wrap onto more rows", () => {
    const text = linesToString(renderMarkdown(TABLE, ctx(60)));
    expect(text).toContain("space");
    expect(text).not.toContain("…");
  });
});
