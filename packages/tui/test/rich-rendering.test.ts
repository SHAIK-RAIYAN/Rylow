import { describe, expect, it } from "vitest";
import { diffViewComponent } from "../src/components/diff-view.js";
import { highlightCode, languageForPath } from "../src/components/highlight.js";
import { prettyJson, renderMarkdown } from "../src/components/markdown.js";
import type { RenderCtx } from "../src/components/types.js";
import { hardWrapLine, linesToString, lineWidth } from "../src/components/utils.js";
import { ThemeResolver } from "../src/theme/resolver.js";
import { getTheme } from "../src/theme/themes/index.js";

const ctx = (
  width: number,
  over: Partial<RenderCtx["caps"]> = {},
  theme = "rylow-dark",
): RenderCtx => ({
  width,
  theme: getTheme(theme),
  caps: {
    colorDepth: 24,
    unicode: "full",
    kittyKeyboard: false,
    synchronizedOutput: false,
    bracketedPaste: false,
    hyperlinks: false,
    ...over,
  },
});

const text = (src: string, width = 80, over: Partial<RenderCtx["caps"]> = {}) =>
  linesToString(renderMarkdown(src, ctx(width, over)));

describe("code blocks (UX2-R02)", () => {
  it("shows the language dim at top-left on a full-width panel, no box", () => {
    const rows = renderMarkdown("```ts\nconst a = 1;\n```", ctx(60));
    expect(rows[0]?.some((s) => s.text === "ts" && s.style?.startsWith("text.subtle"))).toBe(true);
    expect(rows.map(lineWidth)).toEqual([59, 59]);
    expect(linesToString(rows)).not.toMatch(/[│┌┐└┘╭╮╰╯]/);
  });

  it("wraps long lines with a continuation marker and keeps the code text intact", () => {
    const code = `const longName = ${"x".repeat(150)};`;
    const rows = renderMarkdown(`\`\`\`ts\n${code}\n\`\`\``, ctx(50));
    for (const r of rows) expect(lineWidth(r)).toBeLessThanOrEqual(49);
    const body = linesToString(rows).split("\n").slice(1);
    expect(body.length).toBeGreaterThan(2);
    expect(body[0]?.startsWith(" ")).toBe(true);
    for (const r of body.slice(1)) expect(r.startsWith("↪")).toBe(true);
    expect(body.map((r) => r.slice(1).trimEnd()).join("")).toBe(code);
  });

  it("uses an ASCII continuation marker on ASCII terminals", () => {
    const rows = linesToString(
      renderMarkdown(`\`\`\`\n${"y".repeat(100)}\n\`\`\``, ctx(40, { unicode: "ascii" })),
    ).split("\n");
    expect(rows[1]?.startsWith(">")).toBe(true);
  });

  it("highlights an unterminated fence as code so far", () => {
    const rows = renderMarkdown("Here:\n\n```python\ndef f(x):\n    return", ctx(60));
    expect(rows.flat().some((s) => s.style?.includes("syntax.keyword"))).toBe(true);
    expect(linesToString(rows)).toContain("def f(x):");
  });

  it("falls back to plain text for unknown languages", () => {
    const rows = renderMarkdown("```klingon\nqapla'\n```", ctx(60));
    expect(rows.flat().some((s) => s.style?.includes("syntax."))).toBe(false);
    expect(linesToString(rows)).toContain("qapla'");
  });

  it("highlights each curated language scope with a theme token", () => {
    const ts = highlightCode("const x: Foo = call('s', 42); // c", "tsx").flat();
    const styles = new Set(ts.map((s) => s.style));
    for (const t of [
      "syntax.keyword",
      "syntax.string",
      "syntax.number",
      "syntax.comment",
      "syntax.type",
    ]) {
      expect(styles.has(t), t).toBe(true);
    }
  });

  it("maps file names to languages", () => {
    expect(languageForPath("src/a.tsx")).toBe("typescript");
    expect(languageForPath("b/pkg/main.go")).toBe("go");
    expect(languageForPath("Dockerfile")).toBe("dockerfile");
    expect(languageForPath("README")).toBeUndefined();
  });
});

describe("JSON (UX2-R03)", () => {
  it("pretty-prints compact JSON in a json fence and highlights it", () => {
    const rows = renderMarkdown('```json\n{"a":1,"b":[1,2],"c":{"d":"e"}}\n```', ctx(60));
    const out = linesToString(rows).split("\n");
    expect(out.map((l) => l.trimEnd())).toEqual([
      " json",
      " {",
      '   "a": 1,',
      '   "b": [',
      "     1,",
      "     2",
      "   ],",
      '   "c": {',
      '     "d": "e"',
      "   }",
      " }",
    ]);
    expect(rows.flat().some((s) => s.style?.includes("syntax.number"))).toBe(true);
  });

  it("renders invalid JSON as typed", () => {
    const out = text('```json\n{"a":1,\n```');
    expect(out).toContain('{"a":1,');
    expect(prettyJson('{"a":')).toBeUndefined();
  });

  it("keeps already formatted JSON and never rounds big integers", () => {
    expect(prettyJson('{\n  "a": 1\n}')).toBeUndefined();
    expect(prettyJson('{"id":12345678901234567890}')).toBeUndefined();
  });

  it("shows bare JSON (a tool result) as a pretty JSON block", () => {
    const out = text('{"ok":true,"n":[1]}', 60);
    expect(out).toContain('"ok": true');
    expect(out).toContain("json");
  });
});

describe("tables (UX2-R04)", () => {
  const TABLE = [
    "| Name | Qty | Notes |",
    "|:--|--:|:-:|",
    "| apple | 3 | fresh and crunchy fruit from the orchard |",
    "| fig | 12 | dried |",
  ].join("\n");

  it("aligns columns with a bold header and a light rule", () => {
    const rows = renderMarkdown(TABLE, ctx(100));
    const out = linesToString(rows).split("\n");
    expect(out[0]).toMatch(/^Name {3}Qty/);
    expect(out[1]).toMatch(/^─+ {2}─+ {2}─+$/);
    expect(rows[0]?.filter((s) => s.text.trim()).every((s) => s.style?.includes("md.bold"))).toBe(
      true,
    );
    // Right-aligned numbers end in the same column.
    const ends = out.slice(2).map((l) => l.indexOf("3") + 1 || l.indexOf("12") + 2);
    expect(new Set(ends).size).toBe(1);
  });

  it("wraps cells to fit 40 columns and never overflows", () => {
    for (const r of renderMarkdown(TABLE, ctx(40))) expect(lineWidth(r)).toBeLessThanOrEqual(39);
    expect(text(TABLE, 40)).toContain("from the orchard");
  });

  it("falls back to key: value records at very narrow widths", () => {
    const out = text(TABLE, 14);
    expect(out).toContain("Name: apple");
    expect(out).toContain("Qty: 12");
    for (const r of renderMarkdown(TABLE, ctx(14))) expect(lineWidth(r)).toBeLessThanOrEqual(13);
  });

  it("counts CJK widths", () => {
    const rows = renderMarkdown("| a | b |\n|--|--|\n| 日本語 | x |", ctx(40));
    const w = rows.map(lineWidth);
    expect(w[0]).toBeLessThanOrEqual(39);
    expect(linesToString(rows)).toContain("日本語  x");
  });
});

describe("lists (UX2-R05)", () => {
  const NESTED = "- one\n  - two\n    - three\n      - four\n- five";

  it("indents 2 per level with a distinct bullet per level", () => {
    expect(text(NESTED).split("\n")).toEqual([
      "• one",
      "  ◦ two",
      "    ▪ three",
      "      • four",
      "• five",
    ]);
  });

  it("uses - * + on ASCII terminals", () => {
    expect(text(NESTED, 80, { unicode: "ascii" }).split("\n")).toEqual([
      "- one",
      "  * two",
      "    + three",
      "      - four",
      "- five",
    ]);
  });

  it("right-aligns numbers", () => {
    const src = Array.from({ length: 10 }, (_, i) => `${i + 8}. item ${i}`).join("\n");
    const rows = text(src).split("\n");
    expect(rows[0]).toBe(" 8. item 0");
    expect(rows[2]).toBe("10. item 2");
  });

  it("draws task lists as boxes, [ ]/[x] in ASCII", () => {
    expect(text("- [x] done\n- [ ] todo")).toBe("☑ done\n☐ todo");
    expect(text("- [x] done\n- [ ] todo", 80, { unicode: "ascii" })).toBe("[x] done\n[ ] todo");
  });
});

describe("links and paths (UX2-R06)", () => {
  const SRC = "See [the docs](https://a.dev/x) and [https://b.dev](https://b.dev).";

  it("shows underlined text plus a dim url without hyperlink support", () => {
    const rows = renderMarkdown(SRC, ctx(80));
    expect(linesToString(rows)).toBe("See the docs (https://a.dev/x) and https://b.dev.");
    expect(rows.flat().some((s) => s.link)).toBe(false);
    const url = rows.flat().find((s) => s.text.includes("(https://a.dev/x)"));
    expect(url?.style).toBe("text.subtle");
  });

  it("emits OSC 8 links when the terminal supports them, with no url copy", () => {
    const rows = renderMarkdown(SRC, ctx(80, { hyperlinks: true }));
    expect(linesToString(rows)).toBe("See the docs and https://b.dev.");
    const link = rows.flat().find((s) => s.link === "https://a.dev/x");
    expect(link?.text).toBe("the docs");
    const r = new ThemeResolver({ theme: "rylow-dark", colorDepth: 24, hyperlinks: true });
    const out = r.formatLine(rows[0] ?? []);
    expect(out).toContain("\u001b]8;;https://a.dev/x\u001b\\");
    expect(out).toContain("\u001b]8;;\u001b\\");
    const off = new ThemeResolver({ theme: "rylow-dark", colorDepth: 24 });
    expect(off.formatLine(rows[0] ?? [])).not.toContain("\u001b]8");
  });

  it("never links unsafe schemes", () => {
    const rows = renderMarkdown("[x](javascript:alert(1))", ctx(80, { hyperlinks: true }));
    expect(rows.flat().some((s) => s.link)).toBe(false);
  });

  it("keeps the link on wrapped rows", () => {
    const rows = renderMarkdown(
      "[alpha beta gamma delta](https://a.dev)",
      ctx(14, { hyperlinks: true }),
    );
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((l) => l.every((s) => s.link === "https://a.dev"))).toBe(true);
  });

  it("styles file paths as paths", () => {
    const spans = renderMarkdown(
      "Edit src/app.ts:42 and ./a/b.json, not e.g. v1.2.",
      ctx(80),
    ).flat();
    expect(spans.find((s) => s.text === "src/app.ts:42")?.style).toBe("md.path");
    expect(spans.find((s) => s.text === "./a/b.json")?.style).toBe("md.path");
    expect(spans.some((s) => s.style === "md.path" && s.text.startsWith("v1"))).toBe(false);
  });
});

describe("headings, quotes, rules, inline (UX2-R07)", () => {
  it("styles headings by level", () => {
    const s = (src: string) => renderMarkdown(src, ctx(60))[0]?.[0]?.style;
    expect(s("# A")).toBe("accent");
    expect(s("## A")).toBe("md.bold");
    expect(s("### A")).toBe("md.bold+text.muted");
  });

  it("draws a dim bar for quotes and a short dim rule", () => {
    const q = renderMarkdown("> quoted", ctx(60));
    expect(q[0]?.[0]).toEqual({ text: "│ ", style: "text.subtle" });
    const hr = renderMarkdown("---", ctx(120));
    expect(lineWidth(hr[0] ?? [])).toBeLessThanOrEqual(32);
    expect(hr[0]?.[0]?.style).toBe("md.hr");
  });

  it("puts inline code on a subtle background", () => {
    const span = renderMarkdown("a `b` c", ctx(60))[0]?.find((s) => s.text === "b");
    expect(span?.style).toBe("md.code+md.codeBlock.bg");
  });
});

describe("prose width (UX2-R08)", () => {
  it("caps prose at 100 columns while code and tables use the full width", () => {
    const para = "word ".repeat(80);
    const rows = renderMarkdown(`${para}\n\n\`\`\`\n${"c".repeat(150)}\n\`\`\``, ctx(200));
    const proseRows = rows.filter((r) => r.some((s) => s.text.startsWith("word")));
    expect(Math.max(...proseRows.map(lineWidth))).toBeLessThanOrEqual(100);
    expect(Math.max(...rows.map(lineWidth))).toBeGreaterThan(150);
  });
});

describe("diffs (UX2-R09)", () => {
  const DIFF = [
    "--- a/src/x.ts",
    "+++ b/src/x.ts",
    "@@ -1,4 +1,4 @@",
    " import a from 'a';",
    "-const total = items.reduce((a, b) => a + b.qty, 0);",
    "+const total = items.reduce((a, b) => a + b.price, 0);",
    " export {};",
    "@@ -20,2 +20,2 @@",
    "-  return foo(bar, baz);",
    "+  return foo(bar, qux);",
  ].join("\n");

  it("draws a right-aligned gutter, a sign column and a vertical ellipsis between hunks", () => {
    const out = linesToString(diffViewComponent.render({ diff: DIFF }, ctx(80))).split("\n");
    expect(out.map((l) => l.trimEnd())).toEqual([
      " 1  1   import a from 'a';",
      " 2    - const total = items.reduce((a, b) => a + b.qty, 0);",
      "    2 + const total = items.reduce((a, b) => a + b.price, 0);",
      " 3  3   export {};",
      "    ⋮",
      "20    -   return foo(bar, baz);",
      "   20 +   return foo(bar, qux);",
    ]);
  });

  it("highlights only the changed words, on the stronger tint", () => {
    const rows = diffViewComponent.render({ diff: DIFF }, ctx(100));
    const del = rows[1] ?? [];
    const add = rows[2] ?? [];
    const marked = (row: typeof del, kind: string) =>
      row.filter((s) => s.style?.includes(`${kind}.word.bg`)).map((s) => s.text);
    expect(marked(del, "diff.del")).toEqual(["qty"]);
    expect(marked(add, "diff.add")).toEqual(["price"]);
    // The rest of the row keeps the plain tint, out to the right edge.
    expect(lineWidth(del)).toBe(99);
    expect(del.some((s) => s.style?.includes("diff.del.bg"))).toBe(true);
  });

  it("highlights syntax by the file extension at 256 colors and up, not at 16", () => {
    const rich = diffViewComponent.render({ diff: DIFF }, ctx(100)).flat();
    expect(rich.some((s) => s.style?.includes("syntax.keyword"))).toBe(true);
    const basic = diffViewComponent.render({ diff: DIFF }, ctx(100, { colorDepth: 4 })).flat();
    expect(basic.some((s) => s.style?.includes("syntax."))).toBe(false);
    // Word marks still show at 16 colors (inverse), through the theme.
    const r = new ThemeResolver({ theme: "rylow-dark", colorDepth: 4 });
    const word = basic.find((s) => s.style?.includes("diff.add.word.bg"));
    expect(r.formatText("price", word?.style)).toContain("\u001b[");
  });

  it("does not word-highlight unrelated lines", () => {
    const d = "@@ -1 +1 @@\n-alpha beta gamma\n+one two three four";
    const rows = diffViewComponent.render({ diff: d }, ctx(60));
    expect(rows.flat().some((s) => s.style?.includes("word"))).toBe(false);
  });

  it("collapses a big diff with the number of hidden lines", () => {
    const big = `@@ -1,30 +1,30 @@\n${Array.from({ length: 30 }, (_, i) => `+l${i}`).join("\n")}`;
    const rows = diffViewComponent.render({ diff: big, maxLines: 10 }, ctx(60));
    expect(linesToString([rows[rows.length - 1] ?? []])).toBe("… 20 more lines");
  });

  it("uses ':' instead of the ellipsis in ASCII", () => {
    const out = linesToString(
      diffViewComponent.render({ diff: DIFF }, ctx(80, { unicode: "ascii" })),
    );
    expect(out).toContain("    :");
  });

  it("never draws wider than the width at 40 columns", () => {
    for (const r of diffViewComponent.render({ diff: DIFF }, ctx(40))) {
      expect(lineWidth(r)).toBeLessThanOrEqual(39);
    }
  });
});

describe("hardWrapLine", () => {
  it("cuts between graphemes and keeps styles", () => {
    const rows = hardWrapLine([{ text: "ab日本c", style: "x" }], 3);
    expect(rows.map((r) => r.map((s) => s.text).join(""))).toEqual(["ab", "日", "本c"]);
    expect(rows.every((r) => r.every((s) => s.style === "x"))).toBe(true);
    expect(hardWrapLine([], 5)).toEqual([[]]);
  });
});

describe("streaming performance (UX2-R10)", () => {
  const block = (i: number) =>
    [
      `## Section ${i}`,
      "",
      `Paragraph ${i} with **bold**, \`code\`, a [link](https://example.com/${i}) and src/file${i}.ts:${i}. `.repeat(
        3,
      ),
      "",
      "- item one",
      "  - nested item",
      "- item two",
      "",
      "```ts",
      `export function f${i}(a: number, b: string): string {`,
      "  // compute something",
      "  return a + b;",
      "}",
      "```",
      "",
      "| Col A | Col B |",
      "|--|--|",
      `| ${i} | value ${i} |`,
      "",
    ].join("\n");

  const answer = (() => {
    let s = "";
    for (let i = 0; s.length < 100_000; i++) s += block(i);
    return s;
  })();

  it("renders a 100 KB answer streamed in 2000 deltas within a bounded total", () => {
    const step = Math.ceil(answer.length / 2000);
    const c = ctx(100);
    let rows = 0;
    const start = performance.now();
    for (let end = step; ; end += step) {
      rows = renderMarkdown(answer.slice(0, Math.min(end, answer.length)), c).length;
      if (end >= answer.length) break;
    }
    const total = performance.now() - start;
    console.log(`stream 100KB/2000 deltas: ${total.toFixed(0)} ms total, ${rows} rows`);
    expect(rows).toBeGreaterThan(1000);
    // Roughly linear: a 2000-delta stream stays far from the quadratic cost
    // of re-rendering everything on every delta.
    expect(total).toBeLessThan(5000);
  });

  it("one huge code block streams in bounded time and renders plain past the limit", () => {
    const code = Array.from({ length: 3000 }, (_, i) => `const v${i} = ${i}; // line ${i}`).join(
      "\n",
    );
    const src = `\`\`\`ts\n${code}\n\`\`\``;
    const step = Math.ceil(src.length / 400);
    const start = performance.now();
    let rows = 0;
    for (let end = step; ; end += step) {
      rows = renderMarkdown(src.slice(0, Math.min(end, src.length)), ctx(100)).length;
      if (end >= src.length) break;
    }
    const total = performance.now() - start;
    console.log(`stream 3000-line code block/400 deltas: ${total.toFixed(0)} ms, ${rows} rows`);
    expect(rows).toBe(3001);
    expect(total).toBeLessThan(5000);
  });

  it("every prefix of a mixed document renders within the width", () => {
    const doc = block(1) + block(2);
    for (let i = 1; i < doc.length; i += 13) {
      for (const r of renderMarkdown(doc.slice(0, i), ctx(50))) {
        expect(lineWidth(r)).toBeLessThanOrEqual(49);
      }
    }
  });
});

const RICH = [
  "# Rich rendering",
  "",
  "Prose with **bold**, *italic*, ~~strike~~, `inline`, a [link](https://example.com/docs) and src/app.ts:42 in a paragraph that is long enough to wrap on narrow terminals.",
  "",
  "```ts",
  "const total: number = items.reduce((a, b) => a + b.qty, 0); // sum of the order",
  "```",
  "",
  '```json\n{"ok":true,"items":[1,2],"meta":{"name":"x"}}\n```',
  "",
  "| Name | Qty | Notes |",
  "|:--|--:|:-:|",
  "| apple | 3 | fresh and crunchy fruit from the orchard |",
  "| fig | 12 | dried |",
  "",
  "- one",
  "  - two",
  "    - three",
  "- [x] done",
  "- [ ] todo",
  "",
  "> quoted",
].join("\n");

const GOLDEN_DIFF = [
  "--- a/src/x.ts",
  "+++ b/src/x.ts",
  "@@ -1,4 +1,4 @@",
  " import a from 'a';",
  "-const total = items.reduce((a, b) => a + b.qty, 0);",
  "+const total = items.reduce((a, b) => a + b.price, 0);",
  " export {};",
  "@@ -20,2 +20,2 @@",
  "-  return foo(bar, baz);",
  "+  return foo(bar, qux);",
].join("\n");

describe("golden rich frames (UX2)", () => {
  for (const width of [120, 80, 40]) {
    it(`golden: markdown and diff at width ${width}`, async () => {
      const md = linesToString(renderMarkdown(RICH, ctx(width)));
      const df = linesToString(diffViewComponent.render({ diff: GOLDEN_DIFF }, ctx(width)));
      await expect(`${md}\n\n${df}\n`).toMatchFileSnapshot(`golden/rich-${width}.txt`);
    });
  }

  it("golden: ASCII terminal at width 60", async () => {
    const c = ctx(60, { unicode: "ascii" });
    const md = linesToString(renderMarkdown(RICH, c));
    const df = linesToString(diffViewComponent.render({ diff: GOLDEN_DIFF }, c));
    await expect(`${md}\n\n${df}\n`).toMatchFileSnapshot("golden/rich-ascii-60.txt");
  });

  // The escape codes at each color depth (ESC shown as "\e"): a code block, a word diff.
  for (const depth of [24, 8, 4, 0] as const) {
    it(`golden: styled output at color depth ${depth}`, async () => {
      const c = ctx(50, { colorDepth: depth });
      const r = new ThemeResolver({ theme: "rylow-dark", colorDepth: depth });
      const rows = [
        ...renderMarkdown("```ts\nconst a = 1; // x\n```\n\nA `code` and [l](https://a.dev)", c),
        ...diffViewComponent.render({ diff: GOLDEN_DIFF, maxLines: 4 }, c),
      ];
      const out = rows.map((l) => r.formatLine(l).replaceAll("\u001b", "<ESC>")).join("\n");
      await expect(`${out}\n`).toMatchFileSnapshot(`golden/rich-depth-${depth}.txt`);
    });
  }
});
