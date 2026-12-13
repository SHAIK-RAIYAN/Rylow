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
    it(`width ${width}: every row fits and the box is intact`, () => {
      const lines = renderMarkdown(TABLE, ctx(width));
      for (const line of lines) expect(lineWidth(line)).toBeLessThanOrEqual(width - 1);

      const rows = linesToString(lines).split("\n");
      if (width < 20) {
        // Too narrow to draw the box: rows are stacked as "Header: value".
        expect(rows.some((r) => r.startsWith("Command: "))).toBe(true);
        expect(rows.some((r) => r.startsWith("Risk: "))).toBe(true);
        expect(rows.some((r) => /^[│┌├└]/.test(r.trimStart()))).toBe(false);
        return;
      }
      const box = rows.filter((r) => /^[│┌├└]/.test(r.trimStart()));
      expect(box.length).toBeGreaterThan(0);
      // Every table starts with a top border and ends with a bottom border.
      const tops = box.filter((r) => r.trimStart().startsWith("┌")).length;
      const bottoms = box.filter((r) => r.trimStart().startsWith("└")).length;
      expect(tops).toBe(2);
      expect(bottoms).toBe(2);
      // Rows of one table are equally wide, so the borders line up.
      let group: number[] = [];
      for (const r of rows) {
        const t = r.trimStart();
        if (/^[│┌├└]/.test(t)) {
          group.push(lineWidth([{ text: t }]));
          if (t.startsWith("└")) {
            expect(new Set(group).size).toBe(1);
            group = [];
          }
        }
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
});
