import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/loop/agent-runner.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { registerFakeTool, ScriptedClient } from "./helpers/loop-harness.js";

describe("doom-loop ladder", () => {
  let tempDir: string;
  let registry: ToolRegistry;
  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-ladder-"));
    registry = new ToolRegistry();
    registerFakeTool(registry, "read_file", "R0");
  });
  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const same = (id: string) => ({ id, name: "read_file", args: { path: "same.ts" } });
  const newSession = () => SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });

  it("goes notice, synthetic result, then stops with a clear message when nobody can be asked", async () => {
    const client = new ScriptedClient(
      ["1", "2", "3", "4", "5", "6"].map((i) => ({ toolCalls: [same(i)] })),
    );
    const session = await newSession();
    const outcome = await runAgent(
      { prompt: "go", projectRoot: tempDir, session, model: "mock/model" },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("blocked_loop");
    expect(outcome.finalAnswer).toContain("repeating itself");
    const loopResult = session
      .getEvents()
      .find((e) => e.type === "tool.failed" && e.data.code === "LOOP_DETECTED");
    expect(loopResult?.type === "tool.failed" && loopResult.data.error).toContain(
      "you are repeating read_file",
    );
  });

  it("asks the user at rung 3 and keeps going when they agree", async () => {
    const asked: string[] = [];
    const turns = ["1", "2", "3", "4", "5"].map((i) => ({ toolCalls: [same(i)] }));
    const client = new ScriptedClient([...turns, { text: "finished" }]);
    const session = await newSession();
    const outcome = await runAgent(
      {
        prompt: "go",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        canAskUser: true,
        onApprovalRequest: async (p) => {
          asked.push(p.name);
          return { decision: "approve_once" };
        },
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(asked).toEqual(["continue_loop"]);
    expect(outcome.status).toBe("done");
  });

  it("notices the same assistant text three times", async () => {
    let n = 0;
    registerFakeTool(registry, "grep", "R0", { result: () => `hit ${n++}` });
    const text = "I will keep looking through the project for the answer.";
    const client = new ScriptedClient([
      { text, toolCalls: [{ id: "a", name: "grep", args: { q: "1" } }] },
      { text, toolCalls: [{ id: "b", name: "grep", args: { q: "2" } }] },
      { text, toolCalls: [{ id: "c", name: "grep", args: { q: "3" } }] },
      { text: "done" },
    ]);
    const session = await newSession();
    await runAgent(
      { prompt: "go", projectRoot: tempDir, session, model: "mock/model" },
      { modelClient: client, toolRegistry: registry },
    );
    const notice = session
      .getEvents()
      .find((e) => e.type === "user.message" && e.data.origin === "loop");
    expect(notice?.type === "user.message" && notice.data.text).toContain(
      "same message three times",
    );
  });

  it("notices many turns with nothing new", async () => {
    registerFakeTool(registry, "grep", "R0", { result: () => "same answer" });
    const turns = Array.from({ length: 11 }, (_, i) => ({
      toolCalls: [{ id: `g${i}`, name: "grep", args: { q: `q${i}` } }],
    }));
    const client = new ScriptedClient([...turns, { text: "done" }]);
    const session = await newSession();
    await runAgent(
      { prompt: "go", projectRoot: tempDir, session, model: "mock/model" },
      { modelClient: client, toolRegistry: registry },
    );
    const notices = session
      .getEvents()
      .filter((e) => e.type === "user.message" && e.data.origin === "loop")
      .map((e) => (e.type === "user.message" ? e.data.text : ""));
    expect(notices.some((t) => t.includes("no edit and nothing new learned"))).toBe(true);
  });
});

describe("repeated commands are not progress (CLI-R03)", () => {
  it("the same command with the same output, timed differently each run, is noticed", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-ladder-shell-"));
    try {
      const registry = new ToolRegistry();
      let run = 0;
      registerFakeTool(registry, "shell", "R2", {
        result: () => `exit 0 | ${300 + (run++ % 7) * 11}ms | unsandboxed\nshell-0`,
      });
      const turns = Array.from({ length: 11 }, (_, i) => ({
        toolCalls: [{ id: `s${i}`, name: "shell", args: { command: "echo shell-0" } }],
      }));
      const client = new ScriptedClient([...turns, { text: "done" }]);
      const session = await SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });
      await runAgent(
        {
          prompt: "go",
          projectRoot: tempDir,
          session,
          model: "mock/model",
          mode: "yolo",
          allowYolo: true,
        },
        { modelClient: client, toolRegistry: registry },
      );
      const notices = session
        .getEvents()
        .filter((e) => e.type === "user.message" && e.data.origin === "loop")
        .map((e) => (e.type === "user.message" ? e.data.text : ""));
      expect(notices.length).toBeGreaterThan(0);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("steering queue", () => {
  it("adds messages typed during the run after the next tool batch, in the same run", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-steer-"));
    try {
      const registry = new ToolRegistry();
      registerFakeTool(registry, "read_file", "R0");
      const client = new ScriptedClient([
        { toolCalls: [{ id: "a", name: "read_file", args: { path: "x" } }] },
        { text: "ok" },
      ]);
      const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
      let queue = ["also check the tests"];
      const outcome = await runAgent(
        {
          prompt: "go",
          projectRoot: dir,
          session,
          model: "mock/model",
          pendingUserMessages: () => {
            const out = queue;
            queue = [];
            return out;
          },
        },
        { modelClient: client, toolRegistry: registry },
      );
      expect(outcome.status).toBe("done");
      const second = client.requests[1]?.messages ?? [];
      const last = second[second.length - 1];
      expect(JSON.stringify(last)).toContain("also check the tests");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("graceful limits", () => {
  it("writes a model summary at the step limit and hands back needs_input", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-limit-"));
    try {
      const registry = new ToolRegistry();
      let n = 0;
      registerFakeTool(registry, "read_file", "R0", { result: () => `r${n++}` });
      const client = new ScriptedClient([
        { toolCalls: [{ id: "a", name: "read_file", args: { path: "1" } }] },
        { toolCalls: [{ id: "b", name: "read_file", args: { path: "2" } }] },
        { text: "Done: read two files. Left: edit them." },
      ]);
      const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
      const outcome = await runAgent(
        { prompt: "go", projectRoot: dir, session, model: "mock/model", maxTurns: 2 },
        { modelClient: client, toolRegistry: registry },
      );
      expect(outcome.status).toBe("needs_input");
      expect(outcome.finalAnswer).toContain("Done: read two files");
      expect(outcome.finalAnswer).toContain("turn limit");
      // the summary request carries no tools
      expect(client.requests[2]?.tools).toEqual([]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("a final answer that only asks the user something needs input, not done", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-ask-"));
    try {
      const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
      const outcome = await runAgent(
        { prompt: "make it better", projectRoot: dir, session, model: "mock/model" },
        {
          modelClient: new ScriptedClient([{ text: "Which part should I improve?" }]),
          toolRegistry: new ToolRegistry(),
        },
      );
      expect(outcome.status).toBe("needs_input");
      expect(outcome.exitCode).toBe(3);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("reasoning effort", () => {
  it("is resolved once and every request of the tool loop carries the same value", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-effort-"));
    try {
      const registry = new ToolRegistry();
      let n = 0;
      registerFakeTool(registry, "read_file", "R0", { result: () => `r${n++}` });
      const client = new ScriptedClient([
        { toolCalls: [{ id: "a", name: "read_file", args: { path: "1" } }] },
        { toolCalls: [{ id: "b", name: "read_file", args: { path: "2" } }] },
        { text: "done" },
      ]);
      const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
      await runAgent(
        {
          prompt: "go",
          projectRoot: dir,
          session,
          model: "anthropic/effort-model",
          modelInfo: {
            id: "effort-model",
            name: "effort-model",
            provider: "anthropic",
            family: "anthropic-messages",
            contextWindow: 200000,
            maxOutput: 8192,
            caps: {
              tools: true,
              parallelTools: true,
              reasoning: { param: "effort", levels: { low: "low", high: "high" } },
            },
          } as never,
          effort: "high",
        },
        { modelClient: client, toolRegistry: registry },
      );
      const efforts = client.requests.map((r) => r.effort);
      expect(efforts).toHaveLength(3);
      expect(efforts[0]).toBeDefined();
      expect(new Set(efforts).size).toBe(1);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("subagent spend", () => {
  it("counts toward the cost limit", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-spend-"));
    try {
      const registry = new ToolRegistry();
      registerFakeTool(registry, "read_file", "R0");
      const client = new ScriptedClient([
        { toolCalls: [{ id: "a", name: "read_file", args: { path: "1" } }], costUsd: 0.01 },
        { text: "never" },
      ]);
      const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
      const outcome = await runAgent(
        {
          prompt: "go",
          projectRoot: dir,
          session,
          model: "mock/model",
          maxCostUsd: 0.5,
          extraSpend: () => ({ tokens: 0, costUsd: 0.6 }),
        },
        { modelClient: client, toolRegistry: registry },
      );
      expect(outcome.status).toBe("budget_exceeded");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("counts toward the token limit", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-spend2-"));
    try {
      const registry = new ToolRegistry();
      registerFakeTool(registry, "read_file", "R0");
      const client = new ScriptedClient([
        { toolCalls: [{ id: "a", name: "read_file", args: { path: "1" } }] },
        { text: "summary of progress" },
      ]);
      const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
      const outcome = await runAgent(
        {
          prompt: "go",
          projectRoot: dir,
          session,
          model: "mock/model",
          maxTokens: 1000,
          extraSpend: () => ({ tokens: 5000, costUsd: 0 }),
        },
        { modelClient: client, toolRegistry: registry },
      );
      expect(outcome.status).toBe("needs_input");
      expect(outcome.finalAnswer).toContain("token limit");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
