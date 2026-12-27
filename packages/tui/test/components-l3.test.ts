import { marked } from "marked";
import { describe, expect, it, vi } from "vitest";
import {
  composerComponent,
  createComposerState,
  expandPastes,
  PASTE_COLLAPSE_CHARS,
  splitIntoVisualLines,
} from "../src/components/composer.js";
import { diffViewComponent, parseDiff } from "../src/components/diff-view.js";
import { highlightCode } from "../src/components/highlight.js";
import {
  createInputModalState,
  getInputModalCursorCol,
  inputModalComponent,
  sanitizeModalText,
} from "../src/components/input-modal.js";
import { renderMarkdown, wrapPreserved } from "../src/components/markdown.js";
import { userMessageComponent } from "../src/components/message.js";
import { createSelectorState, selectorComponent } from "../src/components/selector.js";
import {
  formatCost,
  type StatusLineProps,
  statusLineComponent,
} from "../src/components/statusline.js";
import type { RenderCtx } from "../src/components/types.js";
import {
  getGraphemes,
  graphemeWidth,
  linesToString,
  lineWidth,
  stringWidth,
} from "../src/components/utils.js";
import type { InputEvent } from "../src/renderer/interface.js";
import { getTheme } from "../src/theme/themes/index.js";

function ctx(width = 80, unicode: "full" | "ascii" = "full"): RenderCtx {
  return {
    width,
    theme: getTheme("rylow-dark"),
    caps: {
      colorDepth: 0,
      unicode,
      kittyKeyboard: false,
      synchronizedOutput: false,
      bracketedPaste: false,
      hyperlinks: false,
    },
  };
}

function key(
  k: string,
  over: Partial<Extract<InputEvent, { type: "key" }>> = {},
): Extract<InputEvent, { type: "key" }> {
  const isChar = k.length === 1;
  return {
    type: "key",
    key: (isChar ? "char" : k) as never,
    text: isChar ? k : undefined,
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    kind: "press",
    ...over,
  };
}

const textOf = (rows: ReturnType<typeof renderMarkdown>) => linesToString(rows);

describe("status line (UX spec)", () => {
  const base: StatusLineProps = { model: "openai/gpt-6.1", mode: "auto-edit", contextPercent: 12 };

  it("left '? for shortcuts', right 'model · mode · N% ctx'", () => {
    const row = linesToString(statusLineComponent.render(base, ctx(80)));
    expect(row.startsWith(" ? for shortcuts")).toBe(true);
    expect(row.trimEnd().endsWith("gpt-6.1 · auto-edit · 12% ctx")).toBe(true);
  });

  it("is exactly one row of width-1 columns at any width", () => {
    for (const width of [20, 30, 40, 80, 200]) {
      const rows = statusLineComponent.render(
        { ...base, subagents: 3, gitBranch: "main" },
        ctx(width),
      );
      expect(rows).toHaveLength(1);
      expect(lineWidth(rows[0] ?? []), `w${width}`).toBe(width - 1);
    }
  });

  it("never drops the mode, whatever the width, model or mode name", () => {
    for (const mode of ["ask", "auto-edit", "plan", "yolo", "auto"]) {
      for (const width of [20, 24, 30, 36, 40, 50, 60, 80]) {
        const row = linesToString(
          statusLineComponent.render(
            {
              model: "anthropic/claude-sonnet-5-5-with-a-very-long-suffix",
              mode,
              effort: "high",
              contextPercent: 91,
              costUsd: 12.3,
              subagents: 2,
              gitBranch: "feature/x",
            },
            ctx(width),
          ),
        );
        expect(row, `${mode} @${width}`).toContain(mode);
      }
    }
  });

  it("handles a CJK model name without overflowing", () => {
    const row = statusLineComponent.render({ ...base, model: "模型模型模型模型模型模型" }, ctx(40));
    expect(lineWidth(row[0] ?? [])).toBe(39);
  });

  it("shows a cost only when known and at least a cent", () => {
    expect(formatCost({ costUsd: 0 })).toBeUndefined();
    expect(formatCost({ costUsd: undefined })).toBeUndefined();
    expect(formatCost({ costUsd: 0.00004 })).toBeUndefined();
    expect(formatCost({ costUsd: 0.0099 })).toBeUndefined();
    expect(formatCost({ costUsd: 0.01 })).toBe("$0.01");
    expect(formatCost({ costUsd: 0.4567 })).toBe("$0.46");
    expect(formatCost({ costUsd: 12.3 })).toBe("$12.30");
    expect(formatCost({ costUsd: 0.15, costUnknown: true })).toBe("$0.15+");
    expect(formatCost({ costUsd: 0, costUnknown: true })).toBeUndefined();
    expect(formatCost({ costUsd: 5, isFree: true })).toBe("free");
    for (const v of [0, 0.00004, 0.0001, 0.004]) {
      for (const costUnknown of [false, true]) {
        const row = linesToString(
          statusLineComponent.render({ ...base, costUsd: v, costUnknown }, ctx(120)),
        );
        expect(row).not.toContain("$");
      }
    }
  });

  it("a contextual hint replaces '? for shortcuts'", () => {
    const row = linesToString(
      statusLineComponent.render({ ...base, hint: "Press Ctrl+C again to exit" }, ctx(100)),
    );
    expect(row.startsWith(" Press Ctrl+C again to exit")).toBe(true);
    expect(row).not.toContain("shortcuts");
  });

  it("ASCII mode uses ASCII separators", () => {
    const row = linesToString(statusLineComponent.render(base, ctx(80, "ascii")));
    expect(row).toContain("gpt-6.1 | auto-edit | 12% ctx");
  });
});

describe("user message keeps whitespace (TUI-COMPONENTS-14)", () => {
  const render = (content: string, width = 40) =>
    linesToString(userMessageComponent.render({ content }, ctx(width))).split("\n");

  it("keeps indentation and runs of spaces", () => {
    expect(render("fix:\n    if (x) {\n        y();\n    }")).toEqual([
      "> fix:",
      "      if (x) {",
      "          y();",
      "      }",
    ]);
    expect(render("a    b")).toEqual(["> a    b"]);
  });

  it("expands tabs to four columns and handles CRLF", () => {
    expect(render("\tindented\r\nnext")).toEqual([">     indented", "  next"]);
  });

  it("wraps long indented lines with the indent on every row", () => {
    const rows = render(`    ${"word ".repeat(30)}`, 30);
    for (const r of rows.slice(1)) expect(r.startsWith("      ")).toBe(true);
    for (const r of rows) expect(stringWidth(r)).toBeLessThanOrEqual(29);
  });

  it("empty input is one empty row; CJK and ZWJ emoji never overflow", () => {
    expect(render("")).toEqual(["> "]);
    for (const text of ["你好世界".repeat(20), "👨‍👩‍👧‍👦".repeat(30), "a".repeat(200)]) {
      for (const width of [20, 40, 200]) {
        for (const r of render(text, width)) {
          expect(stringWidth(r), `${width}`).toBeLessThanOrEqual(width - 1);
        }
      }
    }
  });
});

describe("wrapPreserved", () => {
  it("cuts a word longer than the row between graphemes", () => {
    const rows = wrapPreserved("x".repeat(25), 10).map((r) => r.map((s) => s.text).join(""));
    expect(rows).toEqual(["x".repeat(10), "x".repeat(10), "x".repeat(5)]);
  });

  it("drops only the spaces at the wrap point and keeps the others", () => {
    const rows = (w: number) =>
      wrapPreserved("aaa   bbb   ccc", w).map((r) => r.map((s) => s.text).join(""));
    expect(rows(8)).toEqual(["aaa", "bbb", "ccc"]);
    expect(rows(12)).toEqual(["aaa   bbb", "ccc"]);
    expect(rows(40)).toEqual(["aaa   bbb   ccc"]);
  });
});

describe("composer layout (TUI-COMPONENTS-06/07/08, tabs)", () => {
  it("lays out a 100k-character line in linear time", () => {
    const buffer = `${"lorem ipsum ".repeat(9000)}${"x".repeat(1000)}`;
    const start = performance.now();
    const rows = splitIntoVisualLines(buffer, 76, 2, 2);
    const ms = performance.now() - start;
    expect(rows.length).toBeGreaterThan(1000);
    // Quadratic layout needs minutes for this input.
    expect(ms).toBeLessThan(2000);
    // Offsets tile the buffer exactly.
    expect(rows[0]?.startOffset).toBe(0);
    expect(rows[rows.length - 1]?.endOffset).toBe(buffer.length);
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i]?.startOffset).toBe(rows[i - 1]?.endOffset);
    }
  });

  it("splits at grapheme boundaries (ZWJ emoji, CJK)", () => {
    const buffer = `${"👨‍👩‍👧‍👦".repeat(20)}${"你".repeat(30)}`;
    for (const row of splitIntoVisualLines(buffer, 20, 2, 2)) {
      expect(getGraphemes(row.text).join("")).toBe(row.text);
      expect(stringWidth(row.text)).toBeLessThanOrEqual(18);
    }
  });

  it("the placeholder fits and the right border stays put at 20-200 columns", () => {
    for (const width of [20, 30, 40, 59, 60, 80, 200]) {
      const rows = composerComponent.render(createComposerState(), ctx(width));
      for (const r of rows) expect(lineWidth(r), `w${width}`).toBe(width - 1);
    }
    const at40 = linesToString(composerComponent.render(createComposerState(), ctx(40)));
    expect(at40).toContain("Ask anything, or / for commands");
  });

  it("the queue hint while running fits too", () => {
    for (const width of [20, 40]) {
      const rows = composerComponent.render(
        { ...createComposerState(), running: true },
        ctx(width),
      );
      for (const r of rows) expect(lineWidth(r)).toBe(width - 1);
    }
  });

  it("a tab is measured as 4 columns and drawn as 4 spaces: cursor and rows agree", () => {
    const state = createComposerState();
    state.buffer = "\tx";
    state.cursor = 1;
    expect(graphemeWidth("\t")).toBe(4);
    const rows = composerComponent.render(state, ctx(40));
    expect(linesToString(rows)).toContain("    x");
    for (const r of rows) expect(lineWidth(r)).toBe(39);
    const pos = composerComponent.handleInput?.(key("right"), state, ctx(40));
    expect(pos).toBeNull();
  });

  it("keeps pasted tabs as tabs in the text that is submitted, chips included", () => {
    const s = createComposerState();
    composerComponent.handleInput?.({ type: "paste", text: "a\tb" }, s, ctx());
    expect(s.buffer).toBe("a\tb");
    const big = Array.from({ length: 30 }, (_, i) => `\tline ${i}`).join("\n");
    composerComponent.handleInput?.({ type: "paste", text: big }, s, ctx());
    expect(s.buffer).toContain("[Pasted text #1 · 30 lines]");
    expect(expandPastes(s)).toBe(`a\tb${big}`);
    expect(composerComponent.handleInput?.(key("enter"), s, ctx())).toBe(`a\tb${big}`);
  });

  it("collapses a very long single-line paste by character count", () => {
    const s = createComposerState();
    const long = "z".repeat(PASTE_COLLAPSE_CHARS + 1);
    composerComponent.handleInput?.({ type: "paste", text: long }, s, ctx());
    expect(s.buffer).toBe(`[Pasted text #1 · ${long.length} chars]`);
    expect(expandPastes(s)).toBe(long);
    // Backspace removes the whole chip.
    composerComponent.handleInput?.(key("backspace"), s, ctx());
    expect(s.buffer).toBe("");
    const short = "z".repeat(PASTE_COLLAPSE_CHARS);
    composerComponent.handleInput?.({ type: "paste", text: short }, s, ctx());
    expect(s.buffer).toBe(short);
  });

  it("CRLF pastes become newlines", () => {
    const s = createComposerState();
    composerComponent.handleInput?.({ type: "paste", text: "a\r\nb\rc" }, s, ctx());
    expect(s.buffer).toBe("a\nb\nc");
  });
});

describe("selector (TUI-COMPONENTS-29/30, stray glyph)", () => {
  const items = [
    { id: "a", label: "alpha" },
    { id: "b", label: "beta" },
  ];
  const h = (s: ReturnType<typeof createSelectorState>, k: string, over = {}) =>
    selectorComponent.handleInput?.(key(k, over), s as never);

  it("has no stray '─ ─╮' without a filter, at any width, with or without a badge", () => {
    for (const width of [24, 40, 80]) {
      for (const withBadge of [false, true]) {
        const s = createSelectorState(
          "Pick",
          withBadge ? [{ id: "a", label: "a", badge: "new" }] : items,
        );
        const top =
          linesToString(selectorComponent.render(s as never, ctx(width))).split("\n")[0] ?? "";
        expect(top, `w${width}`).not.toContain("─ ─");
        expect(top.endsWith("─╮")).toBe(true);
        expect(top.startsWith("╭─ Pick ")).toBe(true);
        expect(stringWidth(top)).toBe(width - 1);
      }
    }
  });

  it("with a filter the top row still spans the box", () => {
    const s = createSelectorState("Pick", items);
    h(s, "b");
    const top = linesToString(selectorComponent.render(s as never, ctx(60))).split("\n")[0] ?? "";
    expect(top).toContain("[Filter: b]");
    expect(stringWidth(top)).toBe(59);
  });

  it("Enter with no matching item keeps the selector open", () => {
    const s = createSelectorState("Pick", items);
    h(s, "z");
    h(s, "z");
    expect(h(s, "enter")).toBeNull();
    expect(h(s, "escape")).toBe("cancel");
    // And Enter on a match still selects it.
    h(s, "backspace");
    h(s, "backspace");
    h(s, "b");
    expect((h(s, "enter") as { id: string }).id).toBe("b");
  });

  it("Enter on an empty list does not cancel", () => {
    expect(h(createSelectorState("Pick", []), "enter")).toBeNull();
  });

  it("backspace removes a whole emoji, ZWJ sequence or astral character", () => {
    for (const g of ["😀", "👨‍👩‍👧‍👦", "𠮷", "é", "🇯🇵"]) {
      const s = createSelectorState("Pick", items);
      h(s, "a");
      h(s, "char", { text: g });
      expect(s.filterText).toBe(`a${g}`);
      h(s, "backspace");
      expect(s.filterText).toBe("a");
      h(s, "backspace");
      expect(s.filterText).toBe("");
      h(s, "backspace");
      expect(s.filterText).toBe("");
    }
  });
});

describe("markdown (TUI-COMPONENTS-11/15/16)", () => {
  it("a loose task list shows one checkbox per item", () => {
    const out = textOf(renderMarkdown("- [x] first\n\n- [ ] second\n\n- plain\n", ctx(60)));
    expect(out).toContain("☑ first");
    expect(out).toContain("☐ second");
    expect(out).toContain("• plain");
    expect(out).not.toContain("☑ ☑");
    expect(out).not.toContain("☐ ☐");
    const tight = textOf(renderMarkdown("- [x] a\n- [ ] b\n", ctx(60)));
    expect(tight).toContain("☑ a");
    expect(tight).toContain("☐ b");
  });

  it("<br> is a line break and other inline html keeps its text", () => {
    const out = textOf(renderMarkdown("one<br>two<br/>three<BR />four", ctx(60))).split("\n");
    expect(out).toEqual(["one", "two", "three", "four"]);
    const tags = textOf(
      renderMarkdown(
        'press <kbd>Ctrl</kbd>+<kbd>C</kbd> to <b>stop</b> <span class="x">now</span>',
        ctx(60),
      ),
    );
    expect(tags).toBe("press Ctrl+C to stop now");
    // A lone "<" and a comparison are not tags.
    expect(textOf(renderMarkdown("1 < 2 and 3 > 2", ctx(60)))).toBe("1 < 2 and 3 > 2");
  });

  it("block html loses its tags but keeps its text and <br> breaks", () => {
    const out = textOf(renderMarkdown("<div>\nhello<br>world\n</div>\n", ctx(60)));
    expect(out).toContain("hello");
    expect(out).toContain("world");
    expect(out).not.toContain("<div>");
    expect(out).not.toContain("<br>");
  });

  const doc = [
    "# Title",
    "",
    "Intro with **bold**, `code`, a [link](https://example.com) and a ref [r][1].",
    "",
    "- [x] done",
    "- [ ] todo",
    "",
    "  nested paragraph",
    "",
    "1. one",
    "2. two",
    "   - sub",
    "",
    "> quote",
    "> more",
    "",
    "| a | b |",
    "|---|---|",
    "| 1 | 2 |",
    "",
    "```ts",
    "const x = 1;",
    "",
    "const y = 2;",
    "```",
    "",
    "Trailing paragraph with<br>break.",
    "",
    "[1]: https://ref.example",
    "",
    "---",
    "",
    "last words",
  ].join("\n");

  it("incremental streaming renders exactly what a fresh render would", () => {
    const c = ctx(50);
    for (let end = 1; end <= doc.length; end += 3) {
      const prefix = doc.slice(0, end);
      const streamed = renderMarkdown(prefix, c);
      renderMarkdown("reset the memo", c);
      const fresh = renderMarkdown(prefix, c);
      expect(streamed, `prefix ${end}`).toEqual(fresh);
    }
    const streamed = renderMarkdown(doc, c);
    renderMarkdown("reset the memo", c);
    expect(streamed).toEqual(renderMarkdown(doc, c));
  });

  it("streaming lexes only the unfinished tail, not the whole answer each time", () => {
    const para = (i: number) => `Paragraph ${i} with some **bold** words and \`code\` inside it.`;
    const full = Array.from({ length: 150 }, (_, i) => para(i)).join("\n\n");
    const spy = vi.spyOn(marked, "lexer");
    try {
      renderMarkdown("reset", ctx(80));
      spy.mockClear();
      let quadratic = 0;
      for (let end = 200; end <= full.length; end += 200) {
        renderMarkdown(full.slice(0, end), ctx(80));
        quadratic += end;
      }
      const lexed = spy.mock.calls.reduce((n, [src]) => n + String(src).length, 0);
      expect(lexed).toBeLessThan(quadratic / 5);
    } finally {
      spy.mockRestore();
    }
  });

  it("CRLF documents render like LF ones", () => {
    const lf = renderMarkdown("a\n\nb\n\n- x\n- y", ctx(40));
    renderMarkdown("reset", ctx(40));
    expect(renderMarkdown("a\r\n\r\nb\r\n\r\n- x\r\n- y", ctx(40))).toEqual(lf);
  });

  it("the code label sits next to the gutter, top-left", () => {
    const rows = renderMarkdown("```python\nprint(1)\n```", ctx(40));
    expect(linesToString([rows[0] ?? []]).trim()).toBe("python");
    // The label row and the code rows share the block background.
    expect(rows.every((r) => r.some((s) => s.style?.includes("md.codeBlock.bg")))).toBe(true);
  });
});

describe("diff view (TUI-COMPONENTS-12/13)", () => {
  const rowsOf = (diff: string) =>
    linesToString(diffViewComponent.render({ diff }, ctx(60))).split("\n");

  it("a diff that ends with a newline has no phantom blank row", () => {
    const diff = "@@ -1,2 +1,2 @@\n a\n-b\n+c\n";
    expect(parseDiff(diff)).toHaveLength(4);
    // The first hunk header is not drawn; the row model keeps it.
    expect(rowsOf(diff)).toHaveLength(3);
    expect(parseDiff("@@ -1 +1 @@\n-a\n+b\n\n\n")).toHaveLength(3);
    expect(parseDiff("@@ -1 +1 @@\r\n-a\r\n+b\r\n")).toHaveLength(3);
    expect(parseDiff("")).toEqual([]);
  });

  it("'\\ No newline at end of file' is a note that does not move line numbers", () => {
    const diff = [
      "@@ -1,3 +1,3 @@",
      " keep",
      "-old",
      "\\ No newline at end of file",
      "+new",
      "\\ No newline at end of file",
    ].join("\n");
    const rows = parseDiff(diff);
    expect(rows.map((r) => r.kind)).toEqual(["hunk", "ctx", "del", "note", "add", "note"]);
    expect(rows[2]?.oldNo).toBe(2);
    expect(rows[4]?.newNo).toBe(2);
    const ctxAfter = parseDiff(`${diff}\n tail`).pop();
    expect(ctxAfter?.oldNo).toBe(3);
    expect(ctxAfter?.newNo).toBe(3);
    expect(rowsOf(diff).some((r) => r.includes("No newline at end of file"))).toBe(true);
  });

  it("tabs in a diff are measured like they are drawn", () => {
    const rows = diffViewComponent.render({ diff: "@@ -1 +1 @@\n-\ta\n+\t\tb" }, ctx(30));
    for (const r of rows) expect(lineWidth(r)).toBeLessThanOrEqual(29);
  });

  it("hidden rows are counted with the hint when one is given", () => {
    const diff = `@@ -1,20 +1,20 @@\n${Array.from({ length: 20 }, (_, i) => `+l${i}`).join("\n")}`;
    const rows = diffViewComponent.render({ diff, maxLines: 5, hint: "(ctrl+o to expand)" }, ctx());
    expect(linesToString([rows[rows.length - 1] ?? []])).toBe("… +15 lines (ctrl+o to expand)");
  });
});

describe("highlight (TUI-COMPONENTS-17/18)", () => {
  const spans = (code: string, lang: string) => highlightCode(code, lang).flat();

  it("Rust lifetimes are not strings", () => {
    const code = "fn longest<'a>(x: &'a str, y: &'a str) -> &'a str { x }";
    const s = spans(code, "rust");
    expect(s.some((x) => x.style === "syntax.string")).toBe(false);
    expect(s.map((x) => x.text).join("")).toBe(code);
    expect(s.find((x) => x.text === "'a")?.style).toBe("syntax.type");
    expect(
      spans('let s: &\'static str = "x";', "rust").find((x) => x.text === "'static"),
    ).toBeTruthy();
  });

  it("Rust char literals are still strings", () => {
    for (const lit of ["'x'", "'\\n'", "'\\''", "'\\u{1F600}'", "'\\x41'", "'你'"]) {
      const s = spans(`let c = ${lit};`, "rust");
      expect(s.find((x) => x.text === lit)?.style, lit).toBe("syntax.string");
    }
  });

  it("an unterminated quote in Rust does not swallow the line", () => {
    const rows = highlightCode("let a = 'b;\nlet c = 1;", "rust");
    expect(rows).toHaveLength(2);
    expect(rows[1]?.some((s) => s.style === "syntax.number")).toBe(true);
  });

  it("PowerShell $true / $false / $null are keywords, other variables stay variables", () => {
    const s = spans("if ($true -and $x -eq $null) { $false }", "powershell");
    expect(s.find((x) => x.text === "$true")?.style).toBe("syntax.keyword");
    expect(s.find((x) => x.text === "$null")?.style).toBe("syntax.keyword");
    expect(s.find((x) => x.text === "$false")?.style).toBe("syntax.keyword");
    expect(s.find((x) => x.text === "$x")?.style).toBe("syntax.variable");
    expect(spans("$TRUE", "powershell").find((x) => x.text === "$TRUE")?.style).toBe(
      "syntax.keyword",
    );
  });

  it("bash variables are not affected", () => {
    expect(spans("echo $true", "bash").find((x) => x.text === "$true")?.style).toBe(
      "syntax.variable",
    );
  });
});

describe("input modal (GAP-TUI-INPUT-MODAL-AND-THEMES-19..22)", () => {
  const send = (s: ReturnType<typeof createInputModalState>, ev: InputEvent) =>
    inputModalComponent.handleInput?.(ev, s);
  const type = (s: ReturnType<typeof createInputModalState>, text: string) => {
    for (const ch of getGraphemes(text)) send(s, key(ch));
  };

  it("pasted text loses escapes, controls, tabs and zero-width characters", () => {
    expect(sanitizeModalText("sk-\u001b[31mabc\u001b[0m")).toBe("sk-[31mabc[0m");
    const s = createInputModalState("Key");
    send(s, { type: "paste", text: "  sk-abc​123\t\r\n\u0007 " });
    expect(s.buffer).toBe("  sk-abc123 ");
    expect(s.buffer).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    expect(s.cursor).toBe(s.buffer.length);
  });

  it("typed text is sanitised too, and unmasked fields never echo raw escapes", () => {
    const s = createInputModalState("Name");
    send(s, { ...key("a"), text: "\u001b[2Jx" });
    const out = linesToString(inputModalComponent.render(s, ctx(40)));
    expect(out).not.toContain("\u001b");
  });

  it("scrolls back left when the text shrinks", () => {
    const s = createInputModalState("Name");
    type(s, "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOP");
    inputModalComponent.render(s, ctx(30));
    expect(s.viewStart).toBeGreaterThan(0);
    send(s, key("u", { ctrl: true }));
    type(s, "xy");
    const out = linesToString(inputModalComponent.render(s, ctx(30))).split("\n")[1] ?? "";
    expect(s.viewStart).toBe(0);
    expect(out).toContain("xy");
    expect(out).not.toContain("…");
  });

  it("scrolls back left after deleting from the end of a long text", () => {
    const s = createInputModalState("Name");
    type(s, "a".repeat(60));
    inputModalComponent.render(s, ctx(30));
    for (let i = 0; i < 50; i++) send(s, key("backspace"));
    inputModalComponent.render(s, ctx(30));
    expect(s.viewStart).toBe(0);
    expect(getInputModalCursorCol(s, ctx(30))).toBeLessThan(29);
  });

  it("Home/End, Ctrl+A/E, Ctrl+U and Ctrl+W edit like the composer", () => {
    const s = createInputModalState("Name");
    type(s, "hello big world");
    send(s, key("home"));
    expect(s.cursor).toBe(0);
    send(s, key("end"));
    expect(s.cursor).toBe(15);
    send(s, key("a", { ctrl: true }));
    expect(s.cursor).toBe(0);
    send(s, key("e", { ctrl: true }));
    expect(s.cursor).toBe(15);
    send(s, key("w", { ctrl: true }));
    expect(s.buffer).toBe("hello big ");
    send(s, key("left"));
    send(s, key("left"));
    send(s, key("u", { ctrl: true }));
    expect(s.buffer).toBe("g ");
    expect(s.cursor).toBe(0);
    // Ctrl+W on an empty buffer and Ctrl+U at 0 do nothing.
    send(s, key("u", { ctrl: true }));
    expect(s.buffer).toBe("g ");
  });

  it("the rejection reason has its own wrapped row, and a long title is not lost", () => {
    const s = createInputModalState("Color for md.heading1 (#RRGGBB, empty resets)");
    s.error = "That is not a hex color like #ff8800, try again with six digits after the hash";
    const rows = linesToString(inputModalComponent.render(s, ctx(40))).split("\n");
    const flat = rows.map((r) => r.slice(2, -2).trim()).join(" ");
    expect(flat).toContain("six digits after the hash");
    expect(rows.join("\n")).toContain("empty resets)");
    for (const r of rows) expect(stringWidth(r)).toBe(39);
    // Typing clears the reason.
    send(s, key("x"));
    expect(s.error).toBeUndefined();
  });

  it("masked fields show bullets only", () => {
    const s = createInputModalState("Key", { masked: true });
    type(s, "secret");
    const out = linesToString(inputModalComponent.render(s, ctx(40)));
    expect(out).toContain("••••••");
    expect(out).not.toContain("secret");
  });
});
