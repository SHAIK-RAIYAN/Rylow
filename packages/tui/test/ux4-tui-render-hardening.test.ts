import { describe, expect, it } from "vitest";
import { agentsMonitorComponent } from "../src/components/agents-monitor.js";
import { diffViewComponent } from "../src/components/diff-view.js";
import { highlightCode, highlightLine } from "../src/components/highlight.js";
import { renderMarkdown, wrapRuns } from "../src/components/markdown.js";
import { statusLineComponent } from "../src/components/statusline.js";
import { toolCardComponent } from "../src/components/tool-card.js";
import type { RenderCtx } from "../src/components/types.js";
import { linesToString, oneLine } from "../src/components/utils.js";
import { getTheme } from "../src/theme/themes/index.js";

function ctx(width = 80, colorDepth: 0 | 24 = 0): RenderCtx {
  return {
    width,
    theme: getTheme("rylow-dark"),
    caps: {
      colorDepth,
      unicode: "full",
      kittyKeyboard: false,
      synchronizedOutput: false,
      bracketedPaste: false,
      hyperlinks: false,
    },
  };
}

describe("UX4-TUI-20 wrapRuns: a grapheme wider than the line", () => {
  it("does not start with a blank row at width 1", () => {
    const rows = wrapRuns([{ text: "日本語" }], 1);
    expect(rows.map((r) => r.map((s) => s.text).join(""))).toEqual(["日", "本", "語"]);
  });

  it("still breaks a long ASCII word between graphemes", () => {
    const rows = wrapRuns([{ text: "abcdef" }], 2);
    expect(rows.map((r) => r.map((s) => s.text).join(""))).toEqual(["ab", "cd", "ef"]);
  });
});

describe("UX4-TUI-21 HTML stripping stays linear", () => {
  it("renders many unclosed comments quickly", () => {
    const src = "<!--".repeat(20000);
    const t = performance.now();
    renderMarkdown(src, ctx());
    // Quadratic before (about 0.7s on a fast machine); linear now.
    expect(performance.now() - t).toBeLessThan(400);
  });

  it("strips tags and closed comments as before", () => {
    const out = linesToString(
      renderMarkdown("<div>\n<b>bold</b> <!-- hidden --> kept <!-- open\n</div>", ctx()),
    );
    expect(out).toContain("bold");
    expect(out).toContain("kept");
    expect(out).not.toContain("hidden");
    expect(out).not.toContain("<b>");
    // An unclosed comment is left as typed (only its tags go).
    expect(out).toContain("<!-- open");
  });
});

describe("UX4-TUI-22 highlightLine cache", () => {
  it("returns the same spans as a block highlight of that line", () => {
    const text = 'const x = compute(1, "s");';
    expect(highlightLine(text, "ts")).toEqual(highlightCode(text, "ts")[0]);
    // Cached: the second call gives the very same array.
    expect(highlightLine(text, "ts")).toBe(highlightLine(text, "ts"));
    expect(highlightLine("plain words", "nope")).toEqual([{ text: "plain words" }]);
  });

  it("keeps a 400-row expanded diff cached between renders", () => {
    let d = "--- a/x.ts\n+++ b/x.ts\n@@ -1,400 +1,400 @@\n";
    for (let i = 0; i < 400; i++) d += `${i % 2 ? "+" : "-"}const v${i} = f(${i}, "s");\n`;
    const c = ctx(120, 24);
    const before = highlightLine('const v0 = f(0, "s");', "typescript");
    const first = linesToString(diffViewComponent.render({ diff: d, maxLines: 400 }, c));
    const again = linesToString(diffViewComponent.render({ diff: d, maxLines: 400 }, c));
    expect(again).toBe(first);
    // The first row survived 400 more rows in the cache (a 200-entry FIFO evicted it).
    expect(highlightLine('const v0 = f(0, "s");', "typescript")).toBe(before);
  });
});

describe("UX4-TUI-23 expanded failed card counts what it does not show", () => {
  it("adds a count past the expanded cap", () => {
    const error = ["boom", ...Array.from({ length: 450 }, (_, i) => `detail ${i}`)].join("\n");
    const rows = toolCardComponent.render(
      { name: "shell", state: "failed", error, expanded: true },
      ctx(),
    );
    const text = linesToString(rows);
    expect(text).toContain("detail 399");
    expect(text).not.toContain("detail 400");
    expect(rows[rows.length - 1]?.map((s) => s.text).join("")).toBe("     … +50 lines");
  });

  it("shows no count when everything fits", () => {
    const rows = toolCardComponent.render(
      { name: "shell", state: "failed", error: "boom\nmore", expanded: true },
      ctx(),
    );
    expect(linesToString(rows)).not.toContain("… +");
  });
});

describe("UX4-TUI-24 status line with a bogus context percentage", () => {
  for (const contextPercent of [Number.NaN, Number.POSITIVE_INFINITY]) {
    it(`hides ${contextPercent}`, () => {
      const out = linesToString(
        statusLineComponent.render({ model: "m", mode: "ask", contextPercent }, ctx()),
      );
      expect(out).not.toContain("ctx");
      expect(out).toContain("ask");
    });
  }
});

describe("UX4-TUI-26 oneLine helper", () => {
  it("collapses whitespace runs and trims", () => {
    expect(oneLine("  a\n\tb   c  ")).toBe("a b c");
    expect(oneLine("")).toBe("");
  });

  it("agents monitor still shows a one-line task and error", () => {
    const out = linesToString(
      agentsMonitorComponent.render(
        {
          agents: [
            {
              id: "a1",
              role: "coder",
              model: "m",
              status: "failed",
              turns: 1,
              tokensUsed: 0,
              costUsedUsd: 0,
              elapsedMs: 0,
              task: "fix\n  the   bug",
              error: "bad\nthing",
            },
          ],
        },
        ctx(),
      ),
    );
    expect(out).toContain("fix the bug");
    expect(out).toContain("bad thing");
  });
});
