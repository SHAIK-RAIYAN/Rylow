import { describe, expect, it } from "vitest";
import {
  activeElapsedMs,
  formatWholeSeconds,
  renderSpinnerLine,
} from "../src/components/spinner.js";
import {
  COLLAPSED_DIFF_ROWS,
  humanToolError,
  primaryArgOf,
  riskLabel,
  toolCardComponent,
  toolVerb,
} from "../src/components/tool-card.js";
import type { RenderCtx } from "../src/components/types.js";
import { linesToString, lineWidth } from "../src/components/utils.js";
import { getTheme } from "../src/theme/themes/index.js";

function ctx(
  width = 80,
  over: Partial<RenderCtx> = {},
  unicode: "full" | "ascii" = "full",
): RenderCtx {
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
    ...over,
  };
}

const lines = (n: number, prefix = "out") => Array.from({ length: n }, (_, i) => `${prefix} ${i}`);

describe("tool verbs", () => {
  it("maps tools to plain verbs", () => {
    expect(toolVerb("read_file")).toBe("Read");
    expect(toolVerb("edit_file")).toBe("Edit");
    expect(toolVerb("write_file")).toBe("Write");
    expect(toolVerb("apply_patch")).toBe("Patch");
    expect(toolVerb("shell")).toBe("Bash");
    expect(toolVerb("grep")).toBe("Search");
    expect(toolVerb("list_dir")).toBe("List");
    expect(toolVerb("web_fetch")).toBe("Fetch");
  });

  it("gives plugin and MCP tools a readable name", () => {
    expect(toolVerb("mcp__github__list_issues")).toBe("List issues");
    expect(toolVerb("my-tool")).toBe("My tool");
    expect(toolVerb("")).toBe("");
  });

  it("riskLabel uses words, not codes", () => {
    expect(riskLabel("R3")).toBe("dangerous");
    expect(riskLabel("R2")).toBe("runs a command");
    expect(riskLabel(undefined)).toBe("");
  });
});

describe("shell cards show the command that runs (UX-COPY-29)", () => {
  it("not the model's description", () => {
    expect(primaryArgOf("shell", { command: "npm test", description: "Run the suite" })).toBe(
      "npm test",
    );
    const out = linesToString(
      toolCardComponent.render(
        {
          name: "shell",
          state: "running",
          args: { command: "npm test", description: "Run the suite" },
        },
        ctx(),
      ),
    );
    expect(out).toContain("● Bash npm test");
    expect(out).not.toContain("Run the suite");
  });

  it("falls back to the description only when there is no command", () => {
    expect(primaryArgOf("shell", { description: "Do it" })).toBe("Do it");
  });

  it("cuts a long command with an ellipsis and never overflows, from 20 to 200 columns", () => {
    for (const width of [20, 40, 80, 200]) {
      const rows = toolCardComponent.render(
        {
          name: "shell",
          state: "succeeded",
          args: { command: `echo ${"x".repeat(300)}` },
          summary: "exit 0",
          elapsedMs: 5000,
        },
        ctx(width),
      );
      for (const l of rows) expect(lineWidth(l), `w${width}`).toBeLessThanOrEqual(width - 1);
    }
  });
});

describe("tool errors are human (UX-COPY-28)", () => {
  it("drops the CODE: prefix", () => {
    expect(humanToolError("TOOL_FAILED: boom")).toBe("boom");
    expect(humanToolError("EDIT_NO_MATCH: pattern not found")).toBe("pattern not found");
    expect(humanToolError("POLICY_DENIED: Deleting workspace root is forbidden.")).toBe(
      "Deleting workspace root is forbidden.",
    );
  });

  it("says plain words for codes whose message is addressed to the model", () => {
    expect(humanToolError("TOOL_ARGS_TRUNCATED: your output hit the token limit; split it")).toBe(
      "Skipped: output limit reached",
    );
    expect(humanToolError("NOT_EXECUTED: stopped by the loop guard")).toBe("Skipped");
    expect(humanToolError("NOT_FOUND:")).toBe("Not found");
  });

  it("keeps a message that has no code, and survives empty input", () => {
    expect(humanToolError("ENOENT: no such file")).toBe("ENOENT: no such file");
    expect(humanToolError("")).toBe("Failed");
    expect(humanToolError(undefined)).toBe("Failed");
    expect(humanToolError("\n\n  spaced   out \n")).toBe("spaced out");
  });

  it("the failed card shows one line and no model-facing code", () => {
    const out = linesToString(
      toolCardComponent.render(
        {
          name: "read_file",
          state: "failed",
          args: { path: "a.ts" },
          error: "NOT_READ: File 'a.ts' has not been read in this session. Call read_file first.",
        },
        ctx(),
      ),
    );
    expect(out).toContain("✗ Read a.ts");
    expect(out).not.toContain("NOT_READ");
    expect(out).toContain("⎿ File 'a.ts' has not been read in this session.");
  });
});

describe("collapsed output with an expand hint", () => {
  const props = { name: "shell", state: "succeeded" as const, args: { command: "npm test" } };

  it("shows 3 rows (summary included) then '… +N lines (ctrl+o to expand)'", () => {
    const out = linesToString(
      toolCardComponent.render(
        { ...props, summary: "12 passed", output: lines(43).join("\n") },
        ctx(),
      ),
    ).split("\n");
    expect(out).toEqual([
      "● Bash npm test",
      "  ⎿ 12 passed",
      "     out 0",
      "     out 1",
      "     … +41 lines (ctrl+o to expand)",
    ]);
  });

  it("without a summary the first output line is behind the corner", () => {
    const out = linesToString(
      toolCardComponent.render({ ...props, output: lines(5).join("\n") }, ctx()),
    ).split("\n");
    expect(out.slice(1)).toEqual([
      "  ⎿ out 0",
      "     out 1",
      "     out 2",
      "     … +2 lines (ctrl+o to expand)",
    ]);
  });

  it("short output has no hint", () => {
    const out = linesToString(
      toolCardComponent.render({ ...props, output: lines(3).join("\n") }, ctx()),
    );
    expect(out).not.toContain("ctrl+o");
  });

  it("expanded shows everything and no hint", () => {
    const out = linesToString(
      toolCardComponent.render(
        { ...props, summary: "ok", output: lines(40).join("\n"), expanded: true },
        ctx(),
      ),
    );
    expect(out).toContain("out 39");
    expect(out).not.toContain("ctrl+o");
  });

  it("an expanded card still stops somewhere and says how much it left out", () => {
    const out = linesToString(
      toolCardComponent.render({ ...props, output: lines(1000).join("\n"), expanded: true }, ctx()),
    );
    expect(out).toContain("out 398");
    expect(out).not.toContain("out 700");
    expect(out).toMatch(/… \+600 lines$/);
  });

  it("handles CRLF output, trailing newlines, CJK and 40 columns", () => {
    const rows = toolCardComponent.render(
      {
        ...props,
        output: "你好世界你好世界你好世界你好世界你好世界你好世界\r\nline two\r\n\r\n",
      },
      ctx(40),
    );
    for (const l of rows) expect(lineWidth(l)).toBeLessThanOrEqual(39);
    expect(linesToString(rows)).toContain("line two");
  });

  it("diffs collapse to 12 rows with the same hint", () => {
    const diff = `@@ -1,40 +1,40 @@\n${Array.from({ length: 40 }, (_, i) => `+line ${i}`).join("\n")}`;
    const base = { ...props, name: "edit_file", args: { path: "a.ts" }, summary: "+40", diff };
    const collapsed = toolCardComponent.render(base, ctx());
    // header + summary + 12 diff rows + hint
    expect(collapsed).toHaveLength(2 + COLLAPSED_DIFF_ROWS + 1);
    expect(linesToString([collapsed[collapsed.length - 1] ?? []])).toBe(
      "     … +29 lines (ctrl+o to expand)",
    );
    const open = toolCardComponent.render({ ...base, expanded: true }, ctx());
    expect(open).toHaveLength(2 + 41);
  });
});

describe("tool card states", () => {
  it("awaiting approval says so in words and never prints a risk code", () => {
    const out = linesToString(
      toolCardComponent.render(
        { name: "shell", state: "awaiting-approval", args: { command: "rm x" }, risk: "R3" },
        ctx(),
      ),
    );
    expect(out).toBe("⏸ Bash rm x · waiting for approval");
  });

  it("cancelled says cancelled on its own row", () => {
    expect(
      linesToString(toolCardComponent.render({ name: "grep", state: "cancelled" }, ctx())),
    ).toBe("● Search\n  ⎿ cancelled");
  });

  it("a quick call shows no time; a slow one shows it at the right edge", () => {
    const quick = toolCardComponent.render(
      { name: "grep", state: "succeeded", args: { pattern: "a" }, elapsedMs: 900 },
      ctx(),
    );
    expect(linesToString([quick[0] ?? []])).toBe('● Search "a"');
    const slow =
      toolCardComponent.render(
        { name: "grep", state: "succeeded", args: { pattern: "a" }, elapsedMs: 65_000 },
        ctx(),
      )[0] ?? [];
    expect(linesToString([slow])).toMatch(/1m 05s$/);
    expect(lineWidth(slow)).toBe(79);
  });
});

describe("spinner line", () => {
  it("reads '✻ Working… (12s · esc to interrupt)'", () => {
    const row = linesToString([renderSpinnerLine({ elapsedMs: 12_345 }, ctx())]);
    expect(row).toBe("✻ Working… (12s · esc to interrupt)");
    const quiet = renderSpinnerLine({ elapsedMs: 0, label: "Thinking", hint: "" }, ctx());
    expect(linesToString([quiet])).toBe("✻ Thinking… (0s)");
  });

  it("paused shows ⏸ Waiting for your approval with the time frozen", () => {
    const row = linesToString([renderSpinnerLine({ elapsedMs: 12_000, paused: true }, ctx())]);
    expect(row).toBe("⏸ Waiting for your approval (12s)");
    // The same elapsed value in, the same row out, whatever the tick.
    const at = (tick: number) =>
      linesToString([renderSpinnerLine({ elapsedMs: 5000, paused: true }, ctx(80, { tick }))]);
    expect(at(1)).toBe(at(9));
  });

  it("activeElapsedMs freezes during a pause and carries on after it", () => {
    const o = { startedAt: 1000 };
    expect(activeElapsedMs({ ...o, now: 11_000 })).toBe(10_000);
    // Paused at 6000: stays 5000 however late `now` is.
    expect(activeElapsedMs({ ...o, now: 11_000, pausedAt: 6000 })).toBe(5000);
    expect(activeElapsedMs({ ...o, now: 99_000, pausedAt: 6000 })).toBe(5000);
    // Resumed after 20s of waiting: those 20s do not count.
    expect(activeElapsedMs({ ...o, now: 31_000, pausedTotalMs: 20_000 })).toBe(10_000);
    expect(activeElapsedMs({ startedAt: 5000, now: 1000 })).toBe(0);
  });

  it("animates in unicode, is still with reduced motion, and ASCII in --ascii", () => {
    const frame = (tick: number, over: Partial<RenderCtx> = {}, u: "full" | "ascii" = "full") =>
      linesToString([renderSpinnerLine({ elapsedMs: 0 }, ctx(80, { tick, ...over }, u))]);
    expect(frame(0)).not.toBe(frame(1));
    expect(frame(0, { reducedMotion: true })).toBe(frame(5, { reducedMotion: true }));
    expect(frame(0, { reducedMotion: true })).toContain("✻");
    expect(frame(2, {}, "ascii")).toMatch(/^[ -~…·]*$/);
    expect(frame(2, {}, "ascii").startsWith("-")).toBe(true);
  });

  it("formatWholeSeconds", () => {
    expect(formatWholeSeconds(-5)).toBe("0s");
    expect(formatWholeSeconds(59_999)).toBe("59s");
    expect(formatWholeSeconds(65_000)).toBe("1m 05s");
    expect(formatWholeSeconds(3_720_000)).toBe("1h 02m");
  });
});

describe("spinner line width safety", () => {
  const sctx = (width: number, unicode: "full" | "ascii") =>
    ({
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
    }) as never;
  it("never overflows, running or paused, at any width", () => {
    for (const unicode of ["full", "ascii"] as const) {
      for (const width of [5, 12, 20, 30, 40, 80]) {
        for (const paused of [false, true]) {
          const line = renderSpinnerLine({ elapsedMs: 125000, paused }, sctx(width, unicode));
          expect(lineWidth(line)).toBeLessThanOrEqual(width);
        }
      }
    }
  });
  it("keeps the full text when it fits", () => {
    const s = linesToString([renderSpinnerLine({ elapsedMs: 12000 }, sctx(80, "full"))]);
    expect(s).toContain("Working… (12s · esc to interrupt)");
  });
});
