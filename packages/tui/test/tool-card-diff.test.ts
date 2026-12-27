import { describe, expect, it } from "vitest";
import { approvalCardComponent } from "../src/components/approval.js";
import {
  diffRowCount,
  diffStats,
  diffViewComponent,
  parseDiff,
} from "../src/components/diff-view.js";
import { formatElapsed, spinnerGlyph } from "../src/components/spinner.js";
import {
  primaryArgOf,
  type ToolCardProps,
  toolCardComponent,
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
      colorDepth: 24,
      unicode,
      kittyKeyboard: false,
      synchronizedOutput: false,
      bracketedPaste: false,
      hyperlinks: false,
    },
    ...over,
  };
}

const EDIT_DIFF = [
  "--- a/src/auth/token.ts",
  "+++ b/src/auth/token.ts",
  "@@ -40,7 +40,9 @@",
  " function check(exp: number, now: number) {",
  "-  if (exp < now) return false;",
  "+  if (exp <= now) return false;",
  "+  // expired exactly now",
  "   return true;",
  " }",
].join("\n");

const text = (props: ToolCardProps, c = ctx()) => linesToString(toolCardComponent.render(props, c));

describe("tool card states and glyphs (P12-T03)", () => {
  it("shows the right glyph for every state", () => {
    expect(text({ name: "grep", state: "queued" })).toContain("○ Search");
    expect(text({ name: "grep", state: "awaiting-approval" })).toContain("⏸ Search");
    expect(text({ name: "grep", state: "running" })).toContain("● Search");
    expect(text({ name: "grep", state: "succeeded" })).toContain("● Search");
    expect(text({ name: "grep", state: "failed", error: "boom" })).toContain("✗ Search");
    expect(text({ name: "grep", state: "cancelled" })).toContain("● Search");
  });

  it("a running card keeps one still bullet whatever the tick (the spinner row animates)", () => {
    const at = (tick: number, reducedMotion = false) =>
      text({ name: "shell", state: "running" }, ctx(80, { tick, reducedMotion }));
    expect(at(0)).toBe(at(7));
    expect(at(3, true)).toContain("● Bash");
  });

  it("ASCII mode uses ASCII glyphs only", () => {
    const a = ctx(80, { tick: 1 }, "ascii");
    expect(text({ name: "shell", state: "running" }, a)).toContain("* Bash");
    expect(text({ name: "grep", state: "succeeded", summary: "2 matches" }, a)).toContain(
      "* Search",
    );
    expect(text({ name: "grep", state: "succeeded", summary: "2 matches" }, a)).toContain(
      "L 2 matches",
    );
    expect(text({ name: "grep", state: "failed", error: "x" }, a)).toContain("x Search");
    expect(text({ name: "grep", state: "awaiting-approval" }, a)).toContain("|| Search");
    expect(spinnerGlyph(a)).toBe("/");
  });

  it("formats elapsed time", () => {
    expect(formatElapsed(0)).toBe("0.0s");
    expect(formatElapsed(84)).toBe("0.0s");
    expect(formatElapsed(4234)).toBe("4.2s");
    expect(formatElapsed(65_000)).toBe("1m 05s");
    expect(formatElapsed(3_720_000)).toBe("1h 02m");
  });
});

describe("tool card header (P12-T03)", () => {
  it("is '● {Verb} {primary arg}' with a '⎿ {summary}' row and the time right-aligned when slow", () => {
    const lines = toolCardComponent.render(
      {
        name: "read_file",
        state: "succeeded",
        args: { path: "src/auth/login.test.ts" },
        summary: "84 lines",
        elapsedMs: 3100,
      },
      ctx(80),
    );
    const row = linesToString([lines[0] ?? []]);
    expect(row).toMatch(/^● Read src\/auth\/login\.test\.ts +3\.1s$/);
    expect(lineWidth(lines[0] ?? [])).toBe(79);
    expect(linesToString([lines[1] ?? []])).toBe("  ⎿ 84 lines");
    expect(lines).toHaveLength(2);
  });

  it("truncates the primary arg in the middle to fit narrow widths", () => {
    const lines = toolCardComponent.render(
      {
        name: "read_file",
        state: "succeeded",
        args: { path: "packages/very/long/directory/name/with/many/parts/file.ts" },
        summary: "10 lines",
        elapsedMs: 5000,
      },
      ctx(50),
    );
    const row = linesToString([lines[0] ?? []]);
    expect(row).toContain("…");
    expect(row).toContain("file.ts");
    expect(lineWidth(lines[0] ?? [])).toBeLessThanOrEqual(49);
  });

  it("shows a failing summary in the error color", () => {
    const lines = toolCardComponent.render(
      {
        name: "shell",
        state: "succeeded",
        args: { command: "npm test" },
        summary: "exit 1",
        summaryIsError: true,
      },
      ctx(80),
    );
    const span = (lines[1] ?? []).find((s) => s.text === "exit 1");
    expect(span?.style).toBe("tool.error");
    const ok = toolCardComponent.render(
      { name: "shell", state: "succeeded", args: { command: "npm test" }, summary: "exit 0" },
      ctx(80),
    );
    expect((ok[1] ?? []).find((s) => s.text === "exit 0")?.style).toBe("text.muted");
  });

  it("derives the primary arg per tool", () => {
    expect(primaryArgOf("read_file", { path: "a/b.ts" })).toBe("a/b.ts");
    expect(primaryArgOf("grep", { pattern: "validateToken" })).toBe('"validateToken"');
    // A shell card shows the command that runs, not the model's description of it.
    expect(
      primaryArgOf("shell", { command: "npm install zod@4", description: "Install zod" }),
    ).toBe("npm install zod@4");
    expect(primaryArgOf("shell", { command: "echo a\n  echo b" })).toBe("echo a echo b");
    expect(primaryArgOf("edit_file", { path: "x.ts", edits: [] })).toBe("x.ts");
    expect(primaryArgOf("write_file", { path: "y.ts", content: "..." })).toBe("y.ts");
    expect(primaryArgOf("web_fetch", { url: "https://example.com/a/b?q=1" })).toBe("example.com");
    expect(primaryArgOf("unknown_tool", { label: "hi", count: 3 })).toBe("hi");
  });
});

describe("tool card body (P12-T03)", () => {
  it("a running card shows only the last 3 output lines", () => {
    const out = text({
      name: "run_check",
      state: "running",
      elapsedMs: 4200,
      outputPreview: ["one", "two", "three", "four", "five"],
    });
    expect(out).toContain("⎿ three");
    expect(out).toContain("     five");
    expect(out).not.toContain("two");
    expect(out).toContain("4.2s");
  });

  it("a failed card shows one human line (no model-facing code) and counts the rest", () => {
    const error = "EDIT_NO_MATCH: first\nsecond\nthird\nfourth";
    const lines = toolCardComponent.render({ name: "edit_file", state: "failed", error }, ctx());
    const out = linesToString(lines);
    expect(out).toContain("⎿ first");
    expect(out).not.toContain("EDIT_NO_MATCH");
    expect(out).toContain("… +3 lines (ctrl+o to expand)");
    expect((lines[1] ?? []).some((s) => s.style === "tool.error")).toBe(true);
    // Expanded: the detail follows.
    const open = linesToString(
      toolCardComponent.render(
        { name: "edit_file", state: "failed", error, expanded: true },
        ctx(),
      ),
    );
    expect(open).toContain("second");
    expect(open).toContain("fourth");
    expect(open).not.toContain("ctrl+o");
  });

  it("a successful card without a diff has no body", () => {
    expect(
      toolCardComponent.render({ name: "grep", state: "succeeded", outputPreview: ["x"] }, ctx()),
    ).toHaveLength(1);
  });

  it("approval key hints speak plainly and never print a risk code", () => {
    const r2 = text({
      name: "shell",
      state: "awaiting-approval",
      risk: "R2",
      showApprovalKeys: true,
    });
    expect(r2).toContain("y yes");
    expect(r2).toContain("n no");
    expect(r2).toContain("esc deny");
    expect(r2).not.toContain("R2");
  });
});

describe("diff view (P12-T04)", () => {
  it("counts added and removed lines without the ---/+++ headers", () => {
    expect(diffStats(EDIT_DIFF)).toEqual({ added: 2, removed: 1 });
    // A removed line whose text starts with "--" is still a removed line inside a hunk.
    expect(diffStats("@@ -1,2 +1,1 @@\n--- not a header\n kept")).toEqual({ added: 0, removed: 1 });
    expect(diffStats("")).toEqual({ added: 0, removed: 0 });
  });

  it("does not render the file header lines", () => {
    const rows = parseDiff(EDIT_DIFF).filter((r) => r.kind !== "meta");
    expect(rows[0]?.kind).toBe("hunk");
    // The first hunk header is not drawn, so it is not counted either.
    expect(diffRowCount(EDIT_DIFF)).toBe(6);
    expect(linesToString(diffViewComponent.render({ diff: EDIT_DIFF }, ctx()))).not.toContain(
      "+++",
    );
  });

  it("renders old/new line numbers from the hunk header", () => {
    const out = linesToString(diffViewComponent.render({ diff: EDIT_DIFF }, ctx()))
      .split(String.fromCharCode(10))
      .map((l) => l.trimEnd());
    expect(out[0]).toBe("40 40   function check(exp: number, now: number) {");
    expect(out[1]).toBe("41    -   if (exp < now) return false;");
    expect(out[2]).toBe("   41 +   if (exp <= now) return false;");
    expect(out[3]).toBe("   42 +   // expired exactly now");
    expect(out[4]).toBe("42 43     return true;");
  });

  it("puts add and delete backgrounds on whole rows and highlights the changed words", () => {
    const pair =
      "@@ -1 +1 @@" +
      String.fromCharCode(10) +
      "-const a = 1;" +
      String.fromCharCode(10) +
      "+const a = 2;";
    const lines = diffViewComponent.render({ diff: pair }, ctx(60));
    // The first hunk header is not drawn, so the pair is rows 0 and 1.
    const del = lines[0] ?? [];
    const add = lines[1] ?? [];
    const tinted = (bg: string) => (s: { style?: string | undefined }) =>
      s.style?.includes(`${bg}.bg`) || s.style?.includes(`${bg}.word.bg`);
    expect(del.every(tinted("diff.del"))).toBe(true);
    expect(add.every(tinted("diff.add"))).toBe(true);
    expect(lineWidth(del)).toBe(59);
    expect(lineWidth(add)).toBe(59);
    // Only the changed word is highlighted, not the whole row.
    expect(del.some((s) => s.style?.includes("diff.del.word.bg") && s.text === "1")).toBe(true);
    expect(add.some((s) => s.style?.includes("diff.add.word.bg") && s.text === "2")).toBe(true);
    // The unchanged words stay on the plain row tint.
    expect(del.some((s) => !s.style?.includes("word") && s.text.includes("const a"))).toBe(true);
  });

  it("caps rows and says how many more", () => {
    const big = `@@ -1,40 +1,40 @@\n${Array.from({ length: 40 }, (_, i) => `+line ${i}`).join("\n")}`;
    const lines = diffViewComponent.render({ diff: big, maxLines: 12 }, ctx());
    expect(lines).toHaveLength(13);
    expect(linesToString([lines[12] ?? []])).toBe("… 28 more lines");
  });

  it("never draws a row wider than the width", () => {
    const wide = `@@ -1 +1 @@\n-${"a".repeat(300)}\n+${"b".repeat(300)}`;
    for (const w of [30, 60, 100]) {
      for (const l of diffViewComponent.render({ diff: wide }, ctx(w))) {
        expect(lineWidth(l)).toBeLessThanOrEqual(w - 1);
      }
    }
  });

  it("an apply_patch envelope renders without line numbers", () => {
    const patch = "*** Begin Patch\n*** Update File: a.ts\n@@\n-old\n+new\n*** End Patch";
    const out = linesToString(diffViewComponent.render({ diff: patch }, ctx()));
    expect(out).toContain("*** Update File: a.ts");
    expect(out).toContain("- old");
    expect(out).toContain("+ new");
  });
});

describe("golden tool card frames (P12-T03, P12-T04)", () => {
  const card: ToolCardProps = {
    name: "edit_file",
    state: "succeeded",
    args: { path: "src/auth/token.ts" },
    summary: "+2 −1",
    elapsedMs: 0,
    diff: EDIT_DIFF,
  };

  for (const width of [60, 80]) {
    it(`golden: edit card with diff at width ${width}`, async () => {
      const out = linesToString(toolCardComponent.render(card, ctx(width)));
      await expect(`${out}\n`).toMatchFileSnapshot(`golden/tool-card-edit-${width}.txt`);
    });
  }

  it("golden: every state at width 80", async () => {
    const c = ctx(80, { tick: 3 });
    const frames = [
      {
        name: "read_file",
        state: "succeeded",
        args: { path: "src/auth/login.test.ts" },
        summary: "84 lines",
        elapsedMs: 100,
      },
      {
        name: "grep",
        state: "succeeded",
        args: { pattern: "validateToken" },
        summary: "3 matches in 2 files",
        elapsedMs: 200,
      },
      {
        name: "shell",
        state: "succeeded",
        args: { command: "npm test", description: "Run the tests" },
        summary: "exit 1",
        summaryIsError: true,
        elapsedMs: 4200,
      },
      {
        name: "run_check",
        state: "running",
        args: { kind: "test" },
        elapsedMs: 4200,
        outputPreview: ["PASS src/auth/login.test.ts", "Tests: 12 passed"],
      },
      {
        name: "shell",
        state: "awaiting-approval",
        args: { command: "npm install zod@4" },
        risk: "R2",
      },
      { name: "web_fetch", state: "queued", args: { url: "https://example.com/x" } },
      {
        name: "edit_file",
        state: "failed",
        args: { path: "a.ts" },
        error: "EDIT_NO_MATCH: pattern not found\nClosest candidate:\n40\tfoo",
      },
      { name: "shell", state: "cancelled", args: { command: "sleep 99" }, elapsedMs: 1500 },
    ] satisfies ToolCardProps[];
    const out = frames.map((f) => linesToString(toolCardComponent.render(f, c))).join("\n");
    await expect(`${out}\n`).toMatchFileSnapshot("golden/tool-card-states-80.txt");
  });
});

describe("approval card (P12-T03, P12-T04)", () => {
  const card = (over = {}, c = ctx(70)) =>
    approvalCardComponent.render(
      {
        tool: "shell",
        args: { command: "npm install zod@4", description: "Install zod dependency" },
        risk: "R2",
        cwd: "/work/proj",
        ...over,
      },
      c,
    );

  it("matches the planned layout and fits the width", async () => {
    const lines = card();
    for (const l of lines) expect(lineWidth(l)).toBe(69);
    const out = linesToString(lines);
    expect(out.split("\n")[0]).toMatch(/^╭─ Run command\? ─+╮$/);
    expect(out).toContain("npm install zod@4");
    expect(out).toContain("in /work/proj");
    expect(out).toContain("Install zod dependency");
    expect(out).toContain("❯ 1. Yes");
    expect(out).toContain("2. Yes, don't ask again for `npm install` here");
    expect(out).toContain("3. No, tell Rylow what to do instead  (esc)");
    expect(out).not.toContain("R2");
    await expect(`${out}\n`).toMatchFileSnapshot("golden/approval-card-shell-70.txt");
  });

  it("a dangerous action is only Yes or No, with a red warning instead of R3", () => {
    const out = linesToString(card({ risk: "R3", tool: "delete_path", args: { path: "dist" } }));
    expect(out).toContain("Delete files?");
    expect(out).toContain("This can delete data");
    expect(out).not.toContain("don't ask again");
    expect(out).not.toContain("R3");
  });

  it("shows the diff for edits and scrolls it", async () => {
    const big = `@@ -1,40 +1,40 @@\n${Array.from({ length: 40 }, (_, i) => `+line ${i}`).join("\n")}`;
    const first = linesToString(card({ tool: "edit_file", args: { path: "src/a.ts" }, diff: big }));
    expect(first).toContain("Edit file?");
    expect(first).toContain("src/a.ts");
    expect(first).toContain("+ line 19");
    expect(first).not.toContain("+ line 20");
    expect(first).toContain("rows 1-20 of 40");
    const scrolled = linesToString(
      card({ tool: "edit_file", args: { path: "src/a.ts" }, diff: big, diffOffset: 10 }),
    );
    expect(scrolled).toContain("rows 11-30 of 40");
    expect(scrolled).toContain("+ line 20");
    expect(scrolled).not.toContain("+ line 3 ");
    for (const l of card({ tool: "edit_file", args: { path: "src/a.ts" }, diff: EDIT_DIFF })) {
      expect(lineWidth(l)).toBe(69);
    }
    await expect(
      `${linesToString(card({ tool: "edit_file", args: { path: "src/auth/token.ts" }, diff: EDIT_DIFF }))}\n`,
    ).toMatchFileSnapshot("golden/approval-card-edit-70.txt");
  });
});
