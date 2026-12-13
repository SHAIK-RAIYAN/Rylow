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
    expect(text({ name: "grep", state: "queued" })).toContain("○ grep");
    expect(text({ name: "grep", state: "awaiting-approval" })).toContain("? grep");
    expect(text({ name: "grep", state: "succeeded" })).toContain("✓ grep");
    expect(text({ name: "grep", state: "failed", error: "boom" })).toContain("✗ grep");
    expect(text({ name: "grep", state: "cancelled" })).toContain("⊘ grep");
  });

  it("a running card shows a spinner frame that follows ctx.tick", () => {
    const at = (tick: number) => text({ name: "shell", state: "running" }, ctx(80, { tick }));
    expect(at(0)).toContain("⠋ shell");
    expect(at(2)).toContain("⠹ shell");
    expect(at(10)).toContain("⠋ shell");
  });

  it("reduced motion shows a static glyph whatever the tick", () => {
    const at = (tick: number) =>
      text({ name: "shell", state: "running" }, ctx(80, { tick, reducedMotion: true }));
    expect(at(0)).toBe(at(7));
    expect(at(3)).toContain("• shell");
  });

  it("ASCII mode uses ASCII glyphs and frames only", () => {
    const a = ctx(80, { tick: 1 }, "ascii");
    expect(text({ name: "shell", state: "running" }, a)).toContain("/ shell");
    expect(text({ name: "grep", state: "succeeded" }, a)).toContain("ok grep");
    expect(text({ name: "grep", state: "failed", error: "x" }, a)).toContain("x grep");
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
  it("is '{glyph} {name}  {primary arg}  · {summary}' with the elapsed time right-aligned", () => {
    const lines = toolCardComponent.render(
      {
        name: "read_file",
        state: "succeeded",
        args: { path: "src/auth/login.test.ts" },
        summary: "84 lines",
        elapsedMs: 130,
      },
      ctx(80),
    );
    const row = linesToString([lines[0] ?? []]);
    expect(row).toMatch(/^ {2}✓ read_file {2}src\/auth\/login\.test\.ts {2}· 84 lines +0\.1s$/);
    expect(lineWidth(lines[0] ?? [])).toBe(79);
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
    const span = (lines[0] ?? []).find((s) => s.text === "exit 1");
    expect(span?.style).toBe("tool.error");
    const ok = toolCardComponent.render(
      { name: "shell", state: "succeeded", args: { command: "npm test" }, summary: "exit 0" },
      ctx(80),
    );
    expect((ok[0] ?? []).find((s) => s.text === "exit 0")?.style).toBe("text.muted");
  });

  it("derives the primary arg per tool", () => {
    expect(primaryArgOf("read_file", { path: "a/b.ts" })).toBe("a/b.ts");
    expect(primaryArgOf("grep", { pattern: "validateToken" })).toBe('"validateToken"');
    expect(
      primaryArgOf("shell", { command: "npm install zod@4", description: "Install zod" }),
    ).toBe("Install zod");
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
    expect(out).toContain("│ three");
    expect(out).toContain("│ five");
    expect(out).not.toContain("two");
    expect(out).toContain("4.2s");
  });

  it("a failed card shows the first 3 lines of the error in tool.error", () => {
    const lines = toolCardComponent.render(
      { name: "edit_file", state: "failed", error: "EDIT_NO_MATCH: first\nsecond\nthird\nfourth" },
      ctx(),
    );
    const out = linesToString(lines);
    expect(lines).toHaveLength(3);
    expect(out).toContain("EDIT_NO_MATCH: first");
    expect(out).toContain("│ second");
    expect(out).toContain("│ third");
    expect(out).not.toContain("fourth");
    expect((lines[1] ?? []).some((s) => s.style === "tool.error")).toBe(true);
  });

  it("a successful card without a diff has no body", () => {
    expect(
      toolCardComponent.render({ name: "grep", state: "succeeded", outputPreview: ["x"] }, ctx()),
    ).toHaveLength(1);
  });

  it("approval key hints use the approval card's labels, and never offer always for R3", () => {
    const r2 = text({
      name: "shell",
      state: "awaiting-approval",
      risk: "R2",
      showApprovalKeys: true,
    });
    expect(r2).toContain("[y] yes");
    expect(r2).toContain("[s] yes for session");
    expect(r2).toContain("[a] always");
    expect(r2).not.toContain("[a] session");
    const r3 = text({
      name: "shell",
      state: "awaiting-approval",
      risk: "R3",
      showApprovalKeys: true,
    });
    expect(r3).not.toContain("[a]");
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
    expect(diffRowCount(EDIT_DIFF)).toBe(7);
    expect(linesToString(diffViewComponent.render({ diff: EDIT_DIFF }, ctx()))).not.toContain(
      "+++",
    );
  });

  it("renders old/new line numbers from the hunk header", () => {
    const out = linesToString(diffViewComponent.render({ diff: EDIT_DIFF }, ctx()))
      .split(String.fromCharCode(10))
      .map((l) => l.trimEnd());
    expect(out[1]).toBe("40 40  function check(exp: number, now: number) {");
    expect(out[2]).toBe("41    -  if (exp < now) return false;");
    expect(out[3]).toBe("   41 +  if (exp <= now) return false;");
    expect(out[4]).toBe("   42 +  // expired exactly now");
    expect(out[5]).toBe("42 43    return true;");
  });

  it("puts add and delete backgrounds on whole rows and highlights the changed words", () => {
    const pair =
      "@@ -1 +1 @@" +
      String.fromCharCode(10) +
      "-const a = 1;" +
      String.fromCharCode(10) +
      "+const a = 2;";
    const lines = diffViewComponent.render({ diff: pair }, ctx(60));
    const del = lines[1] ?? [];
    const add = lines[2] ?? [];
    expect(del.every((s) => s.style?.includes("diff.del.bg"))).toBe(true);
    expect(add.every((s) => s.style?.includes("diff.add.bg"))).toBe(true);
    expect(lineWidth(del)).toBe(59);
    expect(lineWidth(add)).toBe(59);
    // Only the changed word is highlighted, not the whole row.
    expect(del.some((s) => s.style?.startsWith("diff.del.word") && s.text === "1")).toBe(true);
    expect(add.some((s) => s.style?.startsWith("diff.add.word") && s.text === "2")).toBe(true);
  });

  it("caps rows and says how many more", () => {
    const big = `@@ -1,40 +1,40 @@\n${Array.from({ length: 40 }, (_, i) => `+line ${i}`).join("\n")}`;
    const lines = diffViewComponent.render({ diff: big, maxLines: 12 }, ctx());
    expect(lines).toHaveLength(13);
    expect(linesToString([lines[12] ?? []])).toBe("… 29 more lines");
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
    expect(out).toContain("-old");
    expect(out).toContain("+new");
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
        ...over,
      },
      c,
    );

  it("matches the planned layout and fits the width", async () => {
    const lines = card();
    for (const l of lines) expect(lineWidth(l)).toBe(69);
    const out = linesToString(lines);
    expect(out.split("\n")[0]).toMatch(/^╭─ Approve shell command\? ─+ R2 ─╮$/);
    expect(out).toContain("npm install zod@4");
    expect(out).toContain("Install zod dependency");
    expect(out).toContain("[y] yes  [s] yes for session  [a] always  [n] no   esc=no");
    await expect(`${out}\n`).toMatchFileSnapshot("golden/approval-card-shell-70.txt");
  });

  it("R3 never offers always", () => {
    expect(linesToString(card({ risk: "R3" }))).not.toContain("[a]");
  });

  it("shows the diff for edits and scrolls it", async () => {
    const big = `@@ -1,40 +1,40 @@\n${Array.from({ length: 40 }, (_, i) => `+line ${i}`).join("\n")}`;
    const first = linesToString(card({ tool: "edit_file", args: { path: "src/a.ts" }, diff: big }));
    expect(first).toContain("Approve edit to src/a.ts?");
    expect(first).toContain("+line 18");
    expect(first).not.toContain("+line 19");
    expect(first).toContain("rows 1-20 of 41");
    const scrolled = linesToString(
      card({ tool: "edit_file", args: { path: "src/a.ts" }, diff: big, diffOffset: 10 }),
    );
    expect(scrolled).toContain("rows 11-30 of 41");
    expect(scrolled).toContain("+line 20");
    expect(scrolled).not.toContain("+line 3 ");
    for (const l of card({ tool: "edit_file", args: { path: "src/a.ts" }, diff: EDIT_DIFF })) {
      expect(lineWidth(l)).toBe(69);
    }
    await expect(
      `${linesToString(card({ tool: "edit_file", args: { path: "src/auth/token.ts" }, diff: EDIT_DIFF }))}\n`,
    ).toMatchFileSnapshot("golden/approval-card-edit-70.txt");
  });
});
