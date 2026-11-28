import { describe, expect, it } from "vitest";
import { parseInlineMarkdown, renderMarkdown } from "../src/components/markdown.js";

describe("Markdown Parser Hang Regression (P00-T01)", () => {
  it("terminates and preserves all characters on unmatched inline markers", () => {
    const unmatchedInputs = ["a * b", "use `foo", "**bold", "x*", "`", "*", "__"];
    for (const input of unmatchedInputs) {
      const spans = parseInlineMarkdown(input);
      const joined = spans.map((s) => s.text).join("");
      expect(joined).toBe(input);
    }

    // Also ensure tricky overlapping markers terminate cleanly
    expect(parseInlineMarkdown("***").length).toBeGreaterThanOrEqual(0);
    expect(parseInlineMarkdown("**a * b").length).toBeGreaterThan(0);
  });

  it("renders every streaming prefix of a 40-line markdown document without hanging", () => {
    const lines = [
      "# Heading One",
      "Here is `inline code` and **bold text** plus *italic* and math 5 * 3.",
      "",
      "## Section Two",
      "- Bullet with `unclosed backtick",
      "* Bullet with *lone asterisk* and extra *",
      "```ts",
      "const x = 5 * 3;",
      "const s = `template string`;",
      "console.log(x, s);",
      "```",
      "",
      "> Blockquote with **unmatched bold and `code",
      "---",
      "### Details",
      "Line 16: `a` + `b` * c",
      "Line 17: **strong** and *em*",
      "Line 18: plain arithmetic 10 * 20 * 30",
      "Line 19: nested `backtick * star` here",
      "Line 20: trailing star *",
      "Line 21: trailing double star **",
      "Line 22: trailing backtick `",
      "Line 23: **bold across words** then *",
      "Line 24: `code` followed by `open",
      "Line 25: *italic* followed by *open",
      "```bash",
      "echo 'hello * world'",
      "npm test -- --run",
      "```",
      "Line 30: ***triple*** and __double__",
      "Line 31: a * b + c * d",
      "Line 32: `k1` = `v1`, `k2",
      "- List item 33 with **bold",
      "- List item 34 with *italic",
      "- List item 35 with `code",
      "Line 36: almost done * here",
      "Line 37: checking `prefix` rendering",
      "Line 38: **final** summary",
      "Line 39: no issues",
      "Line 40: end of sample.",
    ];
    expect(lines.length).toBe(40);
    const fullDoc = lines.join("\n");

    for (let len = 0; len <= fullDoc.length; len++) {
      const prefix = fullDoc.slice(0, len);
      const rendered = renderMarkdown(prefix);
      expect(Array.isArray(rendered)).toBe(true);
    }
  });
});
