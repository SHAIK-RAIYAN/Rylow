import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { ToolRegistry } from "@rylow/core";
import type { RylowEvent } from "@rylow/protocol";
import { createScriptedModelClient } from "@rylow/testkit";
import {
  defaultReadTracker,
  editFileContract,
  executeEditFile,
  executeWriteFile,
  writeFileContract,
} from "@rylow/tools";
import { createComposerState, type RenderCtx, rylowDarkTheme } from "@rylow/tui";
import { describe, expect, it } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { buildFrame, reduceEvent } from "../src/interactive/reducer.js";
import { describeToolResult } from "../src/interactive/tool-feedback.js";
import type { InteractiveState } from "../src/interactive/types.js";

const ctx: RenderCtx = {
  width: 80,
  rows: 24,
  theme: rylowDarkTheme,
  caps: {
    synchronizedOutput: false,
    kittyKeyboard: false,
    bracketedPaste: false,
    hyperlinks: false,
    colorDepth: 0,
    unicode: "full",
  },
};

function makeState(now: { t: number }): InteractiveState {
  return {
    workspaceRoot: "/w",
    sessionId: "s",
    session: {} as InteractiveState["session"],
    model: "mock/echo",
    mode: "ask",
    isRunning: true,
    now: () => now.t,
    queuedPrompts: [],
    shouldQuit: false,
    committedLines: [],
    activeToolCards: new Map(),
    currentAssistantStreaming: "",
    composer: createComposerState(),
    approvalPrompt: null,
    status: { model: "mock/echo", mode: "ask" } as InteractiveState["status"],
    costUsd: 0,
    totalTokens: 0,
  };
}

const ev = (type: string, data: unknown) => ({ type, data }) as unknown as RylowEvent;
const text = (lines: { text: string }[][]) =>
  lines.map((l) => l.map((s) => s.text).join("")).join("\n");

describe("tool card lifecycle in the reducer (P12-T03)", () => {
  it("the running time is now minus the start, from the injected clock", () => {
    const clock = { t: 1_000 };
    const state = makeState(clock);
    reduceEvent(
      state,
      ev("tool.proposed", {
        callId: "c",
        name: "shell",
        args: { command: "npm test" },
        risk: "R2",
      }),
      ctx,
    );
    reduceEvent(state, ev("tool.started", { callId: "c", name: "shell", args: {} }), ctx);
    clock.t = 5_200;
    expect(text(buildFrame(state, ctx).live)).toContain("4.2s");
    clock.t = 7_000;
    expect(text(buildFrame(state, ctx).live)).toContain("6.0s");
  });

  it("tool.approval.requested marks the card awaiting approval; resolving returns it to queued", () => {
    const state = makeState({ t: 0 });
    reduceEvent(
      state,
      ev("tool.proposed", { callId: "c", name: "shell", args: { command: "x" }, risk: "R2" }),
      ctx,
    );
    reduceEvent(
      state,
      ev("tool.approval.requested", {
        callId: "c",
        name: "shell",
        args: {},
        risk: "R2",
        promptOptions: [],
      }),
      ctx,
    );
    expect(state.activeToolCards.get("c")?.status).toBe("awaiting-approval");
    expect(text(buildFrame(state, ctx).live)).toContain("⏸ Bash");
    reduceEvent(
      state,
      ev("tool.approval.resolved", { callId: "c", decision: "approve_once" }),
      ctx,
    );
    expect(state.activeToolCards.get("c")?.status).toBe("queued");
  });

  it("a finished card is committed with its summary, and the time once it is slow", () => {
    const clock = { t: 0 };
    const state = makeState(clock);
    reduceEvent(
      state,
      ev("tool.proposed", {
        callId: "c",
        name: "grep",
        args: { pattern: "validateToken" },
        risk: "R0",
      }),
      ctx,
    );
    reduceEvent(state, ev("tool.started", { callId: "c", name: "grep", args: {} }), ctx);
    clock.t = 2_200;
    const content = JSON.stringify({
      engine: "js",
      results: [
        { path: "a.ts", line: 1, text: "x" },
        { path: "a.ts", line: 9, text: "y" },
        { path: "b.ts", line: 3, text: "z" },
      ],
      truncated: false,
    });
    reduceEvent(state, ev("tool.completed", { callId: "c", name: "grep", content, ok: true }), ctx);
    const row = text(state.committedLines);
    expect(row).toContain('● Search "validateToken"');
    expect(row).toContain("⎿ 3 matches in 2 files");
    expect(row.split("\n")[0]).toMatch(/2\.2s$/);
    expect(state.activeToolCards.size).toBe(0);
  });

  it("a slow failed card keeps its elapsed time and shows a plain error line", () => {
    const clock = { t: 0 };
    const state = makeState(clock);
    reduceEvent(
      state,
      ev("tool.proposed", { callId: "c", name: "shell", args: { command: "x" }, risk: "R2" }),
      ctx,
    );
    reduceEvent(state, ev("tool.started", { callId: "c", name: "shell", args: {} }), ctx);
    clock.t = 2_500;
    reduceEvent(
      state,
      ev("tool.failed", { callId: "c", name: "shell", error: "TOOL_FAILED: boom", code: "X" }),
      ctx,
    );
    const rows = text(state.committedLines).split("\n");
    expect(rows[0]).toMatch(/^✗ Bash x +2\.5s$/);
    // The model-facing code is gone; the message is plain.
    expect(rows[1]).toBe("  ⎿ boom");
  });
});

describe("result summaries and diffs (P12-T03, P12-T04)", () => {
  const j = (o: unknown) => JSON.stringify(o);

  it("summarizes each tool from its structured result", () => {
    expect(
      describeToolResult("read_file", j({ startLine: 1, endLine: 84, totalLines: 200 })).summary,
    ).toBe("84 lines");
    expect(
      describeToolResult("read_file", j({ startLine: 1, endLine: 1, totalLines: 1 })).summary,
    ).toBe("1 line");
    expect(describeToolResult("grep", j({ results: [], truncated: false })).summary).toBe(
      "no matches",
    );
    expect(
      describeToolResult(
        "grep",
        j({
          results: [
            { path: "a", count: 2 },
            { path: "b", count: 5 },
          ],
          truncated: false,
        }),
      ).summary,
    ).toBe("7 matches in 2 files");
    expect(
      describeToolResult("grep", j({ results: [{ path: "a" }, { path: "b" }], truncated: false }))
        .summary,
    ).toBe("2 files");
    expect(describeToolResult("shell", j({ exitCode: 0 }))).toEqual({ summary: "exit 0" });
    expect(describeToolResult("shell", j({ exitCode: 2 }))).toEqual({
      summary: "exit 2",
      summaryIsError: true,
    });
    expect(
      describeToolResult("run_check", j({ status: "failed", summary: { passed: 10, failed: 2 } })),
    ).toEqual({ summary: "2 failed", summaryIsError: true });
    expect(
      describeToolResult("run_check", j({ status: "passed", summary: { passed: 12 } })),
    ).toEqual({ summary: "12 passed" });
    expect(
      describeToolResult("write_file", j({ created: true, diffStat: { added: 5, removed: 0 } }))
        .summary,
    ).toBe("new file +5 −0");
    expect(describeToolResult("glob", j({ matches: ["a", "b"], truncated: true })).summary).toBe(
      "2 matches+",
    );
  });

  it("edit_file gives +added −removed (headers excluded) and the diff", () => {
    const diff = "--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,2 @@\n-a\n+b\n c";
    const r = describeToolResult("edit_file", j({ path: "x.ts", applied: 1, diff }));
    expect(r).toEqual({ summary: "+1 −1", diff });
    expect(describeToolResult("apply_patch", j({ files: [{}, {}], diff })).summary).toBe(
      "+1 −1 in 2 files",
    );
  });

  it("returns nothing for content that is not structured JSON (capped or plain text)", () => {
    expect(describeToolResult("read_file", "plain text")).toEqual({});
    expect(describeToolResult("read_file", '{"cut":')).toEqual({});
    expect(describeToolResult("unknown", j({ a: 1 }))).toEqual({});
  });

  it("an edit_file result puts the diff under the committed card", () => {
    const state = makeState({ t: 0 });
    reduceEvent(
      state,
      ev("tool.proposed", { callId: "c", name: "edit_file", args: { path: "x.ts" }, risk: "R1" }),
      ctx,
    );
    const diff = "--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,2 @@\n-a\n+b\n c";
    reduceEvent(
      state,
      ev("tool.completed", {
        callId: "c",
        name: "edit_file",
        content: JSON.stringify({ diff }),
        ok: true,
      }),
      ctx,
    );
    const out = text(state.committedLines).split("\n");
    expect(out[0]).toContain("● Edit x.ts");
    expect(out[1]).toContain("⎿ +1 −1");
    expect(out[2]).toContain("@@ -1,2 +1,2 @@");
    expect(out.some((l) => l.includes("-a"))).toBe(true);
    expect(out.some((l) => l.includes("+b"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Real app: approval previews and live diffs for edit tools (P12-T04)
// ---------------------------------------------------------------------------

function mockIo() {
  const io = {
    stdin: new EventEmitter() as unknown as NodeJS.ReadableStream,
    stdout: { write: () => true, columns: 80, rows: 24 },
    env: { RYLOW_TEST_TTY: "1", NO_COLOR: "1" },
  };
  return io;
}

function key(text: string) {
  return {
    type: "key",
    key: "char",
    text,
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    kind: "press",
  } as const;
}

async function waitFor(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
}

function editRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register({
    contract: editFileContract,
    execute: async (input, c) =>
      executeEditFile(input, c.projectRoot, {
        bypassReadCheck: true,
        readTracker: defaultReadTracker,
      }),
  });
  registry.register({
    contract: writeFileContract,
    execute: async (input, c) =>
      executeWriteFile(input, c.projectRoot, {
        bypassReadCheck: true,
        readTracker: defaultReadTracker,
      }),
  });
  return registry;
}

describe("approval preview and live diffs in the app (P12-T04)", () => {
  async function setup(
    mode: "ask" | "auto",
    calls: Array<{ name: string; args: Record<string, unknown> }>,
  ) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-p12-"));
    const client = createScriptedModelClient({
      turns: [
        { respond: { toolCalls: calls.map((c, i) => ({ id: `call_${i}`, ...c })) } },
        { respond: { text: "done" } },
      ],
    });
    const app = new InteractiveApp({
      workspaceRoot: dir,
      modelClient: client,
      model: "mock/echo",
      toolRegistry: editRegistry(),
      mode,
      io: mockIo(),
      plain: true,
      trusted: true,
    });
    await app.init();
    return { dir, app };
  }

  it("shows the edit's diff in the approval card before it runs, and the card keeps it after", async () => {
    const { dir, app } = await setup("ask", [
      {
        name: "edit_file",
        args: { path: "a.ts", edits: [{ old: "const x = 1;", new: "const x = 2;" }] },
      },
    ]);
    try {
      await fs.writeFile(path.join(dir, "a.ts"), "line 1\nconst x = 1;\nline 3\n");
      const turn = app.runTurn("edit it");
      await waitFor(() => app.getState().approvalPrompt !== null);
      const prompt = app.getState().approvalPrompt;
      expect(prompt?.name).toBe("edit_file");
      expect(prompt?.diff).toContain("-const x = 1;");
      expect(prompt?.diff).toContain("+const x = 2;");
      // The file is untouched until the user answers.
      expect(await fs.readFile(path.join(dir, "a.ts"), "utf8")).toContain("const x = 1;");
      const frame = text(buildFrame(app.getState(), { ...ctx, width: 80 }).live);
      expect(frame).toContain("Edit file?");
      expect(frame).toContain("a.ts");
      expect(frame).toContain("-const x = 1;");
      app.handleInput(key("y"));
      await turn;
      expect(await fs.readFile(path.join(dir, "a.ts"), "utf8")).toContain("const x = 2;");
      const committed = text(app.getState().committedLines);
      expect(committed).toContain("● Edit a.ts");
      expect(committed).toContain("⎿ +1 −1");
      expect(committed).toContain("+const x = 2;");
    } finally {
      await app.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("never previews an edit to a secret file", async () => {
    const { dir, app } = await setup("ask", [
      { name: "edit_file", args: { path: ".env", edits: [{ old: "KEY=1", new: "KEY=2" }] } },
    ]);
    try {
      await fs.writeFile(path.join(dir, ".env"), "KEY=1\n");
      const turn = app.runTurn("edit env");
      await waitFor(() => app.getState().approvalPrompt !== null);
      expect(app.getState().approvalPrompt?.risk).toBe("R3");
      expect(app.getState().approvalPrompt?.diff).toBeUndefined();
      app.handleInput(key("n"));
      await turn;
      expect(await fs.readFile(path.join(dir, ".env"), "utf8")).toBe("KEY=1\n");
    } finally {
      await app.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("write_file shows a diff computed from the file before it was overwritten", async () => {
    const { dir, app } = await setup("auto", [
      { name: "write_file", args: { path: "w.txt", content: "new one\nsame\n" } },
    ]);
    try {
      await fs.writeFile(path.join(dir, "w.txt"), "old one\nsame\n");
      await app.runTurn("write it");
      const committed = text(app.getState().committedLines);
      expect(committed).toContain("● Write w.txt");
      expect(committed).toContain("-old one");
      expect(committed).toContain("+new one");
    } finally {
      await app.dispose();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
