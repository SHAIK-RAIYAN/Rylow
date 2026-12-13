import { parseInlineMarkdown, renderMarkdown } from "@rylow/tui";
import { describe, expect, it } from "vitest";

describe("markdown parser termination (P00-T01)", () => {
  const unmatched = ["a * b", "use `foo", "**bold", "x*", "`", "*", "__", "5 * 3", "a ** b"];

  for (const input of unmatched) {
    it(`parseInlineMarkdown terminates and keeps all characters for ${JSON.stringify(input)}`, () => {
      const spans = parseInlineMarkdown(input);
      expect(spans.map((s) => s.text).join("")).toBe(input);
    });
  }

  it("still parses matched markers", () => {
    expect(parseInlineMarkdown("a *b* `c` **d**")).toEqual([
      { text: "a " },
      { text: "b", style: "md.italic" },
      { text: " " },
      { text: "c", style: "md.code" },
      { text: " " },
      { text: "d", style: "md.bold" },
    ]);
  });

  it("renderMarkdown completes on every prefix of a streamed answer", () => {
    const sample = [
      "# Summary",
      "",
      "Here is the **fix** for the `parseInlineMarkdown` loop.",
      "Multiplying `5 * 3` gives 15, and 2 * 4 gives 8.",
      "",
      "## Steps",
      "",
      "- Read the *whole* function",
      "- Find the `nextSpecial` branch",
      "* Add a **guard** before the push",
      "",
      "```ts",
      "function canonicalize(p: string): string {",
      "  const abs = path.resolve(p);",
      "  try { return realpathSync.native(abs); } catch { return abs; }",
      "}",
      "```",
      "",
      "> Note: unmatched markers are rendered *literally.",
      "",
      "---",
      "",
      "### Details",
      "",
      "The loop pushes an empty span when `nextSpecial === i`.",
      "That means **i never advances and the CPU spins.",
      "Each iteration must advance by at least one character.",
      "",
      "```",
      "a * b",
      "`unterminated",
      "```",
      "",
      "Edge cases: `*`, `` ` ``, `**`, and __underscores__.",
      "A trailing star*",
      "A trailing backtick`",
      "Mixed **bold *and italic** text*.",
      "",
      "***",
      "",
      "Done.",
    ].join("\n");
    expect(sample.split("\n").length).toBeGreaterThanOrEqual(40);

    for (let end = 0; end <= sample.length; end++) {
      const lines = renderMarkdown(sample.slice(0, end));
      expect(Array.isArray(lines)).toBe(true);
    }
  });
});
