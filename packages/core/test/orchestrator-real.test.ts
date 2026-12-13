import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, ModelInfo, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { defineToolContract, type SubagentResult, subagentSpecSchema } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent } from "../src/loop/agent-runner.js";
import {
  buildSubagentRegistry,
  createLoopSubagentRunner,
  createOrchestratorTools,
  extractLastJsonObject,
  Orchestrator,
  patchTargets,
  subagentMode,
} from "../src/orchestrator/index.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";

type Turn = { text?: string; toolCalls?: Array<{ id: string; name: string; args: object }> };

/** Scripted model: picks a script by a marker found in the task text, one turn per request. */
class RoutedClient implements ModelClient {
  readonly requests: NormalizedRequest[] = [];
  private readonly used = new Map<string, number>();

  constructor(private readonly scripts: Record<string, Turn[]>) {}

  async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
    this.requests.push(req);
    const firstUser = req.messages
      .find((m) => m.role === "user")
      ?.content.map((b) => (b.type === "text" ? b.text : ""))
      .join(" ");
    const key = Object.keys(this.scripts).find((k) => firstUser?.includes(k)) ?? "";
    const turns = this.scripts[key] ?? [{ text: "{}" }];
    const i = this.used.get(key) ?? 0;
    this.used.set(key, i + 1);
    const turn = turns[i] ?? { text: "{}" };
    yield { type: "start", model: req.model.id };
    if (turn.text) yield { type: "text.delta", text: turn.text };
    yield { type: "usage", usage: { inputTokens: 100, outputTokens: 20 } };
    const content: Array<
      | { type: "text"; text: string }
      | { type: "tool_call"; id: string; name: string; args: Record<string, unknown> }
    > = [];
    if (turn.text) content.push({ type: "text", text: turn.text });
    for (const tc of turn.toolCalls ?? [])
      content.push({
        type: "tool_call",
        id: tc.id,
        name: tc.name,
        args: tc.args as Record<string, unknown>,
      });
    yield {
      type: "end",
      stopReason: turn.toolCalls?.length ? "tool_use" : "end_turn",
      message: { role: "assistant", content },
    };
  }
}

const MODEL: ModelInfo = {
  id: "mock/model",
  ref: "mock/model",
  name: "mock",
  provider: "mock",
  family: "openai-chat",
  contextWindow: 100000,
  maxOutput: 8000,
  caps: { tools: true, parallelTools: true, reasoning: false },
};

function fakeTool(
  registry: ToolRegistry,
  name: string,
  risk: "R0" | "R1" | "R2" | "R3",
  calls: Array<Record<string, unknown>>,
) {
  registry.register({
    contract: defineToolContract({
      name,
      description: `fake ${name}`,
      inputSchema: z.record(z.string(), z.unknown()),
      outputSchema: z.unknown(),
      risk,
      concurrencySafe: risk === "R0",
    }),
    execute: async (input) => {
      calls.push(input as Record<string, unknown>);
      return { ok: true, data: `${name} done` };
    },
  });
}

const report = (summary: string, evidence: string) =>
  JSON.stringify({
    status: "completed",
    summary,
    findings: [{ claim: summary, evidence: [evidence], confidence: "high" }],
    assumptions: [],
    risks: [],
  });

describe("loop-backed subagent runner (P11-T02)", () => {
  let dir: string;
  let parent: SessionStore;
  let calls: Array<Record<string, unknown>>;
  let base: ToolRegistry;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-orch-real-"));
    parent = await SessionStore.create({ projectRoot: dir, baseDir: dir, model: "mock/model" });
    calls = [];
    base = new ToolRegistry();
    fakeTool(base, "read_file", "R0", calls);
    fakeTool(base, "write_file", "R1", calls);
    fakeTool(base, "shell", "R2", calls);
    fakeTool(base, "delegate", "R0", calls);
    fakeTool(base, "batch", "R0", calls);
  });

  afterEach(async () => {
    await parent.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const runnerFor = (client: ModelClient, mode: "plan" | "ask" | "auto-edit" = "ask") =>
    createLoopSubagentRunner({
      modelClient: client,
      modelInfoFor: () => MODEL,
      baseRegistry: base,
      parentSession: parent,
      mainModel: "mock/model",
      getParentPolicy: () => ({ mode, rules: [], trusted: true }),
    });

  it("runs two reader subagents through the real loop with isolated sessions and summed usage", async () => {
    const client = new RoutedClient({
      "ALPHA-TASK": [
        { toolCalls: [{ id: "r1", name: "read_file", args: { path: "a.ts" } }] },
        { text: report("alpha found", "a.ts:1") },
      ],
      "BETA-TASK": [
        { toolCalls: [{ id: "r2", name: "read_file", args: { path: "b.ts" } }] },
        { text: report("beta found", "b.ts:1") },
      ],
    });
    const orchestrator = new Orchestrator({
      workspaceRoot: dir,
      sessionStore: parent,
      sessionId: parent.getState().meta.id,
      runnerFn: runnerFor(client),
    });

    const results = (await orchestrator.delegate({
      agents: [
        subagentSpecSchema.parse({ role: "explore", task: "ALPHA-TASK look at a.ts please" }),
        subagentSpecSchema.parse({ role: "explore", task: "BETA-TASK look at b.ts please" }),
      ],
      mode: "wait",
    })) as SubagentResult[];

    expect(results.map((r) => r.status)).toEqual(["completed", "completed"]);
    expect(results.map((r) => r.summary).sort()).toEqual(["alpha found", "beta found"]);
    expect(calls.map((c) => c.path).sort()).toEqual(["a.ts", "b.ts"]);
    // Real usage from each child session: 2 model turns x (100 in + 20 out).
    for (const r of results) {
      expect(r.usage).toMatchObject({ inputTokens: 200, outputTokens: 40, turns: 2 });
      const eventsFile = path.join(parent.sessionDir, "agents", r.id, "events.jsonl");
      const text = await fs.readFile(eventsFile, "utf8");
      expect(text).toContain("tool.completed");
    }
    // The model saw the subagent prompt, not the main one.
    expect(client.requests[0]?.system?.map((s) => s.text).join("\n")).toContain("subagent");
  });

  it("returns a failed result with the raw text when the answer is not JSON", async () => {
    const client = new RoutedClient({ "GAMMA-TASK": [{ text: "I looked around, all fine." }] });
    const orchestrator = new Orchestrator({ workspaceRoot: dir, runnerFn: runnerFor(client) });
    const [r] = (await orchestrator.delegate({
      agents: [subagentSpecSchema.parse({ role: "explore", task: "GAMMA-TASK do something" })],
      mode: "wait",
    })) as SubagentResult[];
    expect(r?.status).toBe("failed");
    expect(r?.summary).toContain("I looked around, all fine.");
  });

  it("a writer cannot edit outside its assigned files (OUT_OF_SCOPE) but can edit inside", async () => {
    const client = new RoutedClient({
      "WRITE-TASK": [
        {
          toolCalls: [
            { id: "w1", name: "write_file", args: { path: "src/other.ts", content: "x" } },
            { id: "w2", name: "write_file", args: { path: "src/mine.ts", content: "y" } },
            { id: "w3", name: "write_file", args: { path: "../escape.ts", content: "z" } },
          ],
        },
        { text: report("wrote mine", "src/mine.ts:1") },
      ],
    });
    const orchestrator = new Orchestrator({
      workspaceRoot: dir,
      settings: { allowWritersWithoutWorktree: true },
      runnerFn: runnerFor(client),
    });
    const [r] = (await orchestrator.delegate({
      agents: [
        subagentSpecSchema.parse({
          role: "implement",
          task: "WRITE-TASK edit my file please",
          scope: { write: true, files: ["src/mine.ts"], worktree: false },
        }),
      ],
      mode: "wait",
    })) as SubagentResult[];
    expect(r?.status).toBe("completed");
    expect(calls.map((c) => c.path)).toEqual(["src/mine.ts"]);
    const events = await fs.readFile(
      path.join(parent.sessionDir, "agents", r?.id ?? "", "events.jsonl"),
      "utf8",
    );
    expect(events).toContain("OUT_OF_SCOPE: src/other.ts is outside your assigned files");
    expect(events).toContain("OUT_OF_SCOPE: ../escape.ts is outside your assigned files");
  });

  it("never gives subagents shell, delegate, batch or R2+ tools", () => {
    const reader = buildSubagentRegistry(
      base,
      subagentSpecSchema.parse({ role: "r", task: "read things here" }),
    );
    expect(reader.list().map((t) => t.contract.name)).toEqual(["read_file"]);
    const writer = buildSubagentRegistry(
      base,
      subagentSpecSchema.parse({
        role: "w",
        task: "write things here",
        scope: { write: true, files: ["a.ts"], worktree: true },
      }),
    );
    expect(writer.list().map((t) => t.contract.name)).toEqual(["read_file", "write_file"]);
  });

  it("is never looser than the parent: plan stays plan, writers cap at auto-edit", () => {
    expect(subagentMode("plan", true)).toBe("plan");
    expect(subagentMode("yolo", true)).toBe("auto-edit");
    expect(subagentMode("auto", false)).toBe("plan");
  });

  it("a parent deny rule applies to the subagent", async () => {
    const client = new RoutedClient({
      "DENY-TASK": [
        { toolCalls: [{ id: "d1", name: "read_file", args: { path: "a.ts" } }] },
        { text: report("tried", "a.ts:1") },
      ],
    });
    const runner = createLoopSubagentRunner({
      modelClient: client,
      modelInfoFor: () => MODEL,
      baseRegistry: base,
      parentSession: parent,
      mainModel: "mock/model",
      getParentPolicy: () => ({
        mode: "ask",
        rules: [{ tool: "read_file", effect: "deny", scope: "user" } as never],
        trusted: true,
      }),
    });
    const orchestrator = new Orchestrator({ workspaceRoot: dir, runnerFn: runner });
    await orchestrator.delegate({
      agents: [subagentSpecSchema.parse({ role: "r", task: "DENY-TASK read the env" })],
      mode: "wait",
    });
    expect(calls).toEqual([]);
  });

  it("times out a runner that never settles", async () => {
    const orchestrator = new Orchestrator({
      workspaceRoot: dir,
      runnerFn: () => new Promise<SubagentResult>(() => {}),
    });
    const [r] = (await orchestrator.delegate({
      agents: [
        subagentSpecSchema.parse({
          role: "r",
          task: "STUCK-TASK never returns",
          budget: { timeoutSec: 1 },
        }),
      ],
      mode: "wait",
    })) as SubagentResult[];
    expect(r?.status).toBe("timeout");
  }, 10000);

  it("extracts the last JSON object and patch targets", () => {
    expect(extractLastJsonObject('noise {"a":1} more {"b":"}"} tail')).toEqual({ b: "}" });
    expect(extractLastJsonObject("none")).toBeUndefined();
    expect(
      patchTargets("*** Begin Patch\n*** Update File: a.ts\n*** Move to: b.ts\n*** End Patch"),
    ).toEqual(["a.ts", "b.ts"]);
    expect(patchTargets("--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b")).toEqual(["x.ts"]);
  });

  it("the main agent delegates two readers through the registered delegate tool (P11-T03)", async () => {
    const client = new RoutedClient({
      "PARENT-GO": [
        {
          toolCalls: [
            {
              id: "del1",
              name: "delegate",
              args: {
                agents: [
                  { role: "explore", task: "ALPHA-TASK summarize package alpha" },
                  { role: "explore", task: "BETA-TASK summarize package beta" },
                ],
              },
            },
          ],
        },
        { text: "Both packages summarized." },
      ],
      "ALPHA-TASK": [
        { toolCalls: [{ id: "r1", name: "read_file", args: { path: "a.ts" } }] },
        { text: report("alpha summary", "a.ts:1") },
      ],
      "BETA-TASK": [
        { toolCalls: [{ id: "r2", name: "read_file", args: { path: "b.ts" } }] },
        { text: report("beta summary", "b.ts:1") },
      ],
    });
    const orchestrator = new Orchestrator({
      workspaceRoot: dir,
      sessionStore: parent,
      sessionId: parent.getState().meta.id,
      runnerFn: runnerFor(client),
    });
    const registry = new ToolRegistry();
    for (const t of base.list()) registry.register(t);
    for (const t of createOrchestratorTools(orchestrator)) registry.register(t);
    base = registry; // subagent registries are filtered from the same one

    const outcome = await runAgent(
      {
        prompt: "PARENT-GO",
        projectRoot: dir,
        session: parent,
        model: "mock/model",
        modelInfo: MODEL,
        mode: "ask",
      },
      { modelClient: client, toolRegistry: registry, sessionStore: parent, orchestrator },
    );
    expect(outcome.status).toBe("done");
    const toolResult = parent
      .getState()
      .messages.flatMap((m) => m.content)
      .find((b) => b.type === "tool_result" && b.toolCallId === "del1");
    const text = JSON.stringify(toolResult);
    expect(text).toContain("alpha summary");
    expect(text).toContain("beta summary");
    expect(orchestrator.listAgents()).toHaveLength(2);
    // The parent loop was offered delegate; the children were not.
    const offered = (r: NormalizedRequest) => r.tools.map((t) => t.name);
    expect(offered(client.requests[0] as NormalizedRequest)).toContain("delegate");
    const childReq = client.requests.find((r) =>
      r.messages[0]?.content.some((b) => b.type === "text" && b.text.includes("ALPHA-TASK")),
    );
    expect(offered(childReq as NormalizedRequest)).toEqual(["read_file"]);
  });

  it("a writer delegation is R1: refused in plan mode, never started", async () => {
    const client = new RoutedClient({
      "PLAN-GO": [
        {
          toolCalls: [
            {
              id: "del2",
              name: "delegate",
              args: {
                agents: [
                  {
                    role: "implement",
                    task: "WRITE-TASK edit my file please",
                    scope: { write: true, files: ["src/mine.ts"], worktree: true },
                  },
                ],
              },
            },
          ],
        },
        { text: "ok" },
      ],
    });
    const orchestrator = new Orchestrator({ workspaceRoot: dir, runnerFn: runnerFor(client) });
    const registry = new ToolRegistry();
    for (const t of createOrchestratorTools(orchestrator)) registry.register(t);
    await runAgent(
      {
        prompt: "PLAN-GO",
        projectRoot: dir,
        session: parent,
        model: "mock/model",
        modelInfo: MODEL,
        mode: "plan",
      },
      { modelClient: client, toolRegistry: registry, sessionStore: parent, orchestrator },
    );
    expect(orchestrator.getTotalSpawned()).toBe(0);
    const result = JSON.stringify(
      parent
        .getState()
        .messages.flatMap((m) => m.content)
        .find((b) => b.type === "tool_result" && b.toolCallId === "del2"),
    );
    expect(result).toContain("not allowed in plan mode");
  });
});
