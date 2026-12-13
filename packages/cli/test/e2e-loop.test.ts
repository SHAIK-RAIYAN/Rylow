import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import { createMockIo, ScriptedClient, toolPairErrors } from "./helpers/app-harness.js";

/**
 * Phase 04 exit gate: one interactive session driven by a scripted model
 * through the real tool registry. After every step the session history must
 * pair each tool_call with exactly one tool_result.
 */
describe("agent loop end to end (P04 exit gate)", () => {
  let workspace: string;
  let app: InteractiveApp;
  let client: ScriptedClient;
  let approvalPrompts = 0;

  const node = process.execPath.includes(" ") ? "node" : process.execPath;
  const quick = `${node} -e "process.stdout.write('hi')"`;
  const slow = `${node} -e "setTimeout(() => {}, 20000)"`;
  const shell = (id: string, command: string) => ({
    id,
    name: "shell",
    args: { command, description: "run node" },
  });

  beforeAll(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-e2e-loop-"));
    for (const name of ["a.ts", "b.ts", "c.ts"]) {
      await fs.writeFile(path.join(workspace, name), `export const ${name[0]} = 1;\n`, "utf8");
    }
    client = new ScriptedClient([
      // 1. plan mode: an edit attempt, then the model adapts
      { toolCalls: [{ id: "w1", name: "write_file", args: { path: "new.ts", content: "x" } }] },
      { text: "Plan: create new.ts exporting x." },
      // 2. parallel reads
      {
        toolCalls: ["a.ts", "b.ts", "c.ts"].map((p, i) => ({
          id: `r${i}`,
          name: "read_file",
          args: { path: p },
        })),
      },
      { text: "Read all three files." },
      // 3. approve for session, then the same command again
      { toolCalls: [shell("s1", quick)] },
      { toolCalls: [shell("s2", quick)] },
      { text: "Ran it twice." },
      // 4. a long command, interrupted mid-tool
      { toolCalls: [shell("L1", slow)] },
    ]);
    const { io } = createMockIo();
    app = new InteractiveApp({
      workspaceRoot: workspace,
      modelClient: client,
      model: "mock/echo",
      toolRegistry: createDefaultToolRegistry(),
      mode: "plan",
      trusted: true,
      io,
      plain: true,
    });
    await app.init();
  });

  afterAll(async () => {
    app.exit(0);
    // Windows may hold the folder briefly while the killed process tree exits.
    await fs.rm(workspace, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });

  /** Answers approval cards like a user would, counting them. */
  function autoAnswer(choice: "once" | "session"): () => void {
    const timer = setInterval(() => {
      if (app.getState().approvalPrompt) {
        approvalPrompts += 1;
        void (app as unknown as { resolveApproval(c: string): Promise<void> }).resolveApproval(
          choice,
        );
      }
    }, 5);
    return () => clearInterval(timer);
  }

  const session = () => app.getState().session;
  const results = () =>
    session()
      .getState()
      .messages.flatMap((m) => m.content)
      .filter((b) => b.type === "tool_result");

  it("plan mode: a denied edit is fed back and the model adapts", async () => {
    await app.runTurn("add new.ts");
    expect(existsSync(path.join(workspace, "new.ts"))).toBe(false);
    const denied = results().find((r) => r.type === "tool_result" && r.toolCallId === "w1");
    expect(denied?.type === "tool_result" && denied.content).toContain("POLICY_DENIED");
    expect(toolPairErrors(session())).toEqual([]);
  });

  it("runs parallel reads and records each result once", async () => {
    app.getState().mode = "ask";
    await app.runTurn("read the files");
    const reads = results().filter(
      (r) => r.type === "tool_result" && r.toolCallId.startsWith("r") && r.ok,
    );
    expect(reads).toHaveLength(3);
    expect(toolPairErrors(session())).toEqual([]);
  });

  it("approve-for-session is reused for the identical command", async () => {
    approvalPrompts = 0;
    const stop = autoAnswer("session");
    try {
      await app.runTurn("run it twice");
    } finally {
      stop();
    }
    expect(approvalPrompts).toBe(1);
    const ran = results().filter(
      (r) => r.type === "tool_result" && (r.toolCallId === "s1" || r.toolCallId === "s2"),
    );
    expect(ran.map((r) => r.type === "tool_result" && r.ok)).toEqual([true, true]);
    expect(toolPairErrors(session())).toEqual([]);
  });

  it("an interrupt mid-tool cancels the turn and leaves no dangling call", async () => {
    const stop = autoAnswer("once");
    const started = Date.now();
    const turn = app.runTurn("run the slow command");
    const interrupter = setInterval(() => {
      const running = session()
        .getEvents()
        .some((e) => e.type === "tool.started" && e.data.callId === "L1");
      if (running) {
        clearInterval(interrupter);
        (app as unknown as { handleCtrlC(): void }).handleCtrlC();
      }
    }, 10);
    try {
      await turn;
    } finally {
      clearInterval(interrupter);
      stop();
    }
    expect(Date.now() - started).toBeLessThan(15000);
    const last = session().getEvents().at(-1);
    expect(last?.type === "turn.completed" && last.data.status).toBe("cancelled");
    expect(results().some((r) => r.type === "tool_result" && r.toolCallId === "L1")).toBe(true);
    expect(toolPairErrors(session())).toEqual([]);
    expect(app.getState().isRunning).toBe(false);
  });
});
