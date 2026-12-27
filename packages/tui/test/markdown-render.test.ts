import { describe, expect, it } from "vitest";
import { highlightCode, normalizeLanguage } from "../src/components/highlight.js";
import { renderMarkdown, wrapRuns } from "../src/components/markdown.js";
import type { RenderCtx } from "../src/components/types.js";
import { linesToString, lineWidth } from "../src/components/utils.js";
import { ThemeResolver } from "../src/theme/resolver.js";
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

const DOC = [
  "# Title with `code` and **bold**",
  "",
  "## Second level",
  "",
  "### Third level",
  "",
  "#### Fourth level *emphasis*",
  "",
  "A paragraph with **bold**, *italic*, ~~strike~~, `inline code`, and a [link](https://example.com/docs) that is long enough to wrap onto a second line at narrow widths.",
  "",
  "Plain link: [https://example.com](https://example.com) and [same](same).",
  "",
  "1. First item",
  "2. Second item with a very long description that needs to wrap around with a hanging indent under the number",
  "   - nested bullet one",
  "   - nested bullet two",
  "10. Tenth",
  "",
  "- [x] done task",
  "- [ ] open task",
  "",
  "> A quoted line that is long enough to wrap and shows the bar on each row of the quote block.",
  "",
  "| Name | Qty | Notes |",
  "|:-----|----:|:-----:|",
  "| apple | 3 | fresh and crunchy fruit from the orchard |",
  "| **fig** | 12 | `dried` |",
  "",
  "---",
  "",
  "```ts",
  "const total: number = items.reduce((a, b) => a + b.qty, 0); // sum of all the quantities in the order",
  "```",
  "",
  "```",
  "no language",
  "```",
  "",
  "Done.",
].join("\n");

describe("golden markdown frames (P12-T02)", () => {
  for (const width of [60, 100]) {
    it(`golden: every element at width ${width}`, async () => {
      const text = linesToString(renderMarkdown(DOC, ctx(width)));
      await expect(`${text}\n`).toMatchFileSnapshot(`golden/markdown-${width}.txt`);
    });
  }

  it("no rendered row is wider than the width minus one, at any width", () => {
    for (const width of [20, 30, 40, 60, 80, 100, 140]) {
      for (const line of renderMarkdown(DOC, ctx(width))) {
        expect(lineWidth(line), `width ${width}: ${JSON.stringify(line)}`).toBeLessThanOrEqual(
          width - 1,
        );
      }
    }
  });
});

describe("markdown rendering (P12-T02)", () => {
  const styles = (src: string, width = 80) => renderMarkdown(src, ctx(width)).flat();

  it("styles inline formatting and nested emphasis", () => {
    const spans = styles("a **b *c*** ~~d~~ `e`");
    const styleOf = (t: string) => spans.find((s) => s.text === t)?.style;
    expect(styleOf("b ")).toBe("md.bold");
    expect(styleOf("c")).toBe("md.bold+md.italic");
    expect(styleOf("d")).toBe("md.strike");
    expect(styleOf("e")).toBe("md.code+md.codeBlock.bg");
  });

  it("composite styles resolve to merged formatting", () => {
    const r = new ThemeResolver({ theme: "rylow-dark", colorDepth: 24 });
    const out = r.formatText("x", "md.bold+md.italic");
    expect(out).toContain("1;3m");
  });

  it("shows a link's URL (muted) only when it differs from the text", () => {
    const differs = linesToString(renderMarkdown("[docs](https://a.dev/x)", ctx(80)));
    expect(differs).toBe("docs (https://a.dev/x)");
    const same = linesToString(renderMarkdown("[https://a.dev](https://a.dev)", ctx(80)));
    expect(same).toBe("https://a.dev");
    const spans = styles("[docs](https://a.dev/x)");
    expect(spans[0]?.style).toBe("md.link");
    expect(spans[1]?.style).toBe("text.subtle");
  });

  it("word-wraps paragraphs and keeps hanging indent in lists", () => {
    const text = linesToString(
      renderMarkdown("- alpha beta gamma delta epsilon zeta eta theta iota kappa", ctx(24)),
    );
    expect(text.split("\n")).toEqual([
      "• alpha beta gamma",
      "  delta epsilon zeta",
      "  eta theta iota kappa",
    ]);
  });

  it("breaks a word longer than the line instead of overflowing", () => {
    const lines = wrapRuns([{ text: "x".repeat(25) }], 10);
    expect(lines.map((l) => l.map((s) => s.text).join(""))).toEqual([
      "x".repeat(10),
      "x".repeat(10),
      "x".repeat(5),
    ]);
  });

  it("fits table cells to the width by wrapping them, with light separators only", () => {
    const text = linesToString(
      renderMarkdown(
        `| a | b |
|---|---|
| short | ${"w ".repeat(40)}|`,
        ctx(40),
      ),
    );
    const rows = text.split("\n");
    expect(rows[1]).toMatch(/^─+ +─+$/);
    expect(text).not.toMatch(/[│┌┐└┘├┤┬┴┼]/);
    expect(rows.length).toBeGreaterThan(3);
    for (const row of rows) expect(row.length).toBeLessThanOrEqual(39);
  });

  it("renders a code block on a panel with a dim language label and no box", () => {
    const lines = renderMarkdown("```ts\nconst a = 1;\n```", ctx(40));
    expect(lines).toHaveLength(2);
    // The language label sits top-left, dim, on the panel.
    expect(lines[0]?.[1]).toEqual({ text: "ts", style: "text.subtle+md.codeBlock.bg" });
    expect(linesToString([lines[0] ?? []]).trim()).toBe("ts");
    expect(lines.every((l) => l.every((s) => s.style?.includes("md.codeBlock.bg")))).toBe(true);
    // The panel fills the block width.
    expect(lines.map(lineWidth)).toEqual([39, 39]);
    // A long line wraps with a continuation marker in the gutter, never overflowing.
    const wide = renderMarkdown(`\`\`\`\n${"y".repeat(100)}\n\`\`\``, ctx(40));
    expect(wide.length).toBe(3);
    expect(wide.map(lineWidth)).toEqual([39, 39, 39]);
    expect(linesToString(wide).split("\n")[1]?.startsWith("↪")).toBe(true);
    // The code text itself is copyable: only the gutter is added.
    const text = linesToString(wide)
      .split("\n")
      .map((r) => r.slice(1).trimEnd())
      .join("");
    expect(text).toBe("y".repeat(100));
  });

  it("highlights a TS block: const gets the syntax.keyword color", () => {
    const lines = renderMarkdown("```ts\nconst a = 1;\n```", ctx(60));
    const constSpan = lines[1]?.find((s) => s.text === "const");
    expect(constSpan?.style).toContain("syntax.keyword");
    const r = new ThemeResolver({ theme: "rylow-dark", colorDepth: 24 });
    const kw = getTheme("rylow-dark").palette.violet as string;
    const [rr, gg, bb] = [1, 3, 5].map((i) => Number.parseInt(kw.slice(i, i + 2), 16));
    expect(r.formatText("const", constSpan?.style)).toContain(`38;2;${rr};${gg};${bb}`);
  });

  it("an unclosed fence renders as code so far, highlighted", () => {
    const open = renderMarkdown("```ts\nconst a = 1;", ctx(60));
    expect(open.length).toBe(2);
    expect(open.every((l) => l.some((s) => s.style?.includes("md.codeBlock.bg")))).toBe(true);
    expect(open.flat().some((s) => s.style?.includes("syntax.keyword"))).toBe(true);
    const closed = renderMarkdown("```ts\nconst a = 1;\n```", ctx(60));
    expect(closed).toEqual(open);
  });

  it("repeated renders of the same text agree (block cache is transparent)", () => {
    const a = renderMarkdown(DOC, ctx(70));
    const b = renderMarkdown(DOC, ctx(70));
    expect(b).toEqual(a);
    expect(renderMarkdown(DOC, ctx(50))).not.toEqual(a);
  });
});

describe("syntax highlighter (P12-T02)", () => {
  const kinds = (code: string, lang: string) =>
    highlightCode(code, lang)
      .flat()
      .filter((s) => s.style)
      .map((s) => `${s.text}:${s.style?.replace("syntax.", "")}`);

  it("handles every supported language alias without throwing", () => {
    for (const lang of [
      "ts",
      "typescript",
      "js",
      "json",
      "bash",
      "sh",
      "powershell",
      "ps1",
      "python",
      "py",
      "go",
      "rust",
      "java",
      "c",
      "cpp",
      "c++",
      "csharp",
      "cs",
      "yaml",
      "yml",
      "toml",
      "diff",
      "sql",
      "html",
      "css",
      "markdown",
      "md",
    ]) {
      expect(normalizeLanguage(lang), lang).toBeDefined();
      expect(() =>
        highlightCode('x = 1 // y\n<a b="c">\n\'unterminated\n/* open', lang),
      ).not.toThrow();
    }
    expect(normalizeLanguage("klingon")).toBeUndefined();
    expect(highlightCode("a b", "klingon")).toEqual([[{ text: "a b" }]]);
  });

  it("classifies keywords, strings, numbers, comments, calls and types", () => {
    const k = kinds('const x: Foo = call("s", 42); // note', "ts");
    expect(k).toContain("const:keyword");
    expect(k).toContain("Foo:type");
    expect(k).toContain("call:function");
    expect(k).toContain('"s":string');
    expect(k).toContain("42:number");
    expect(k).toContain("// note:comment");
  });

  it("highlights across lines: block comments, JSON keys, diff lines", () => {
    expect(kinds("/* a\nb */ x", "js")).toEqual(["/* a:comment", "b */:comment"]);
    expect(kinds('{"k": "v", "n": 1, "t": true}', "json")).toEqual(
      expect.arrayContaining(['"k":function', '"v":string', "1:number", "true:keyword"]),
    );
    const diff = highlightCode("-old\n+new\n ctx", "diff");
    expect(diff.map((l) => l[0]?.style)).toEqual(["diff.del", "diff.add", undefined]);
  });

  it("covers shell variables, PowerShell cmdlets, python docstrings, yaml keys, sql", () => {
    expect(kinds("echo $HOME # hi", "bash")).toEqual(
      expect.arrayContaining(["$HOME:variable", "# hi:comment"]),
    );
    expect(kinds("Get-ChildItem $x", "powershell")).toEqual(
      expect.arrayContaining(["$x:variable"]),
    );
    expect(kinds('"""doc\nstring"""\ndef f(): pass', "python")).toEqual(
      expect.arrayContaining(['"""doc:string', 'string""":string', "def:keyword"]),
    );
    expect(kinds("name: rylow\nok: true # c", "yaml")).toEqual(
      expect.arrayContaining(["name::function", "# c:comment"]),
    );
    expect(kinds("SELECT a FROM t WHERE x = 1", "sql")).toEqual(
      expect.arrayContaining(["SELECT:keyword", "FROM:keyword", "1:number"]),
    );
  });

  it("falls back to plain text for huge blocks and unknown languages, keeping every line", () => {
    const big = Array.from({ length: 2500 }, (_, i) => `const a${i} = ${i};`).join("\n");
    const rows = highlightCode(big, "ts");
    expect(rows).toHaveLength(2500);
    expect(rows[0]).toEqual([{ text: "const a0 = 0;" }]);
    expect(highlightCode("a\n\nb", "klingon")).toEqual([[{ text: "a" }], [], [{ text: "b" }]]);
  });

  it("highlights the curated languages", () => {
    for (const [lang, code, kw] of [
      ["ts", "const a = 1", "const"],
      ["go", "func main() {}", "func"],
      ["rust", "fn main() {}", "fn"],
      ["java", "public class A {}", "public"],
      ["kotlin", "fun main() {}", "fun"],
      ["swift", "func f() {}", "func"],
      ["ruby", "def f; end", "def"],
      ["php", "<?php function f() {}", "function"],
      ["csharp", "public class A {}", "public"],
      ["dockerfile", "FROM node:22", "FROM"],
    ] as const) {
      const k = kinds(code, lang);
      expect(
        k.some((x) => x.startsWith(`${kw}:keyword`)),
        `${lang}: ${k.join(" ")}`,
      ).toBe(true);
    }
  });
});
