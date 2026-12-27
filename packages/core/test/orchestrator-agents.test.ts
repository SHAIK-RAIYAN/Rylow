import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, ModelInfo, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { defineToolContract, type SubagentResult, subagentSpecSchema } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AgentRegistry,
  buildSubagentRegistry,
  createLoopSubagentRunner,
  Orchestrator,
  parseAgentDefinition,
} from "../src/orchestrator/index.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";

type Turn = { text?: string; toolCalls?: Array<{ id: string; name: string; args: object }> };

class ScriptClient implements ModelClient {
  readonly requests: NormalizedRequest[] = [];
  private i = 0;
  constructor(private readonly turns: Turn[]) {}
  async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
    this.requests.push(req);
    const turn = this.turns[this.i++] ?? { text: "{}" };
    yield { type: "start", model: req.model.id };
    if (turn.text) yield { type: "text.delta", text: turn.text };
    yield { type: "usage", usage: { inputTokens: 10, outputTokens: 5 } };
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
  risk: "R0" | "R1" | "R2",
  calls: Array<Record<string, unknown>>,
  data: unknown = `${name} done`,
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
      return { ok: true, data };
    },
  });
}

const doneJson = JSON.stringify({
  status: "completed",
  summary: "all good",
  findings: [],
  assumptions: [],
  risks: [],
});

describe("agent definitions", () => {
  it("parses a valid definition and names the problem in an invalid one", () => {
    const ok = parseAgentDefinition(
      "---\nname: triage\ndescription: Sorts bugs\ntools: [read_file, grep]\nmaxTurns: 10\nbudget:\n  maxTokens: 5000\n---\nBe brief.\n",
      "/x/triage.md",
      "project",
    );
    expect("def" in ok && ok.def).toMatchObject({
      name: "triage",
      tools: ["read_file", "grep"],
      budget: { maxTurns: 10, maxTokens: 5000 },
      prompt: "Be brief.",
      source: "project",
    });
    const bad = (text: string) => {
      const r = parseAgentDefinition(text, "/x/a.md", "user");
      return "error" in r ? r.error : "";
    };
    expect(bad("no header")).toContain("YAML header");
    expect(bad("---\ndescription: x\ntools: [rm_rf]\n---\n")).toContain("unknown tool 'rm_rf'");
    expect(bad("---\ndescription: x\nsurprise: 1\n---\n")).toContain("a.md");
    expect(bad("---\nname: Bad Name\ndescription: x\n---\n")).toContain("name");
    expect(bad("---\nname: ok\n---\n")).toContain("description");
  });

  it("loads definitions, lets project override user, and reports bad files without stopping", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-agentdefs-"));
    try {
      const user = path.join(dir, "user");
      const project = path.join(dir, "project");
      await fs.mkdir(user);
      await fs.mkdir(project);
      await fs.writeFile(path.join(user, "triage.md"), "---\ndescription: user one\n---\n");
      await fs.writeFile(path.join(project, "triage.md"), "---\ndescription: project one\n---\n");
      await fs.writeFile(path.join(project, "broken.md"), "---\ndescription: [\n---\n");
      const reg = new AgentRegistry();
      const errors = await reg.load([
        { dir: user, source: "user" },
        { dir: project, source: "project" },
        { dir: path.join(dir, "missing"), source: "project" },
      ]);
      expect(reg.get("triage")?.description).toBe("project one");
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("broken.md");
      expect(reg.names()).toEqual(expect.arrayContaining(["explore", "review", "test", "write"]));
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("delegate with agent names", () => {
  it("applies the preset (role, tools, budget, instructions) and the explicit spec wins", async () => {
    const seen: Array<{
      role: string;
      tools?: string[] | undefined;
      write: boolean;
      turns?: number | undefined;
      tokens?: number | undefined;
      instructions?: string | undefined;
    }> = [];
    const orchestrator = new Orchestrator({
      agentDirs: [],
      runnerFn: async (node) => {
        seen.push({
          role: node.spec.role,
          tools: node.spec.scope.tools,
          write: node.spec.scope.write,
          turns: node.spec.budget.maxTurns,
          tokens: node.spec.budget.maxTokens,
          instructions: node.instructions,
        });
        return {
          id: node.id,
          role: node.spec.role,
          status: "completed",
          summary: "ok",
          findings: [],
          artifacts: [],
          filesChanged: [],
          checks: [],
          assumptions: [],
          risks: [],
          usage: { inputTokens: 1, outputTokens: 1, costUsd: 0, turns: 1 },
          transcript: "x",
        } satisfies SubagentResult;
      },
    });
    await orchestrator.delegate({
      agents: [
        subagentSpecSchema.parse({ agent: "review", task: "Review the auth change please." }),
        subagentSpecSchema.parse({
          agent: "explore",
          task: "Map the build setup please.",
          budget: { maxTurns: 3 },
        }),
      ],
      mode: "wait",
    });
    const review = seen.find((s) => s.role === "review");
    const explore = seen.find((s) => s.role === "explore");
    expect(review?.tools).toContain("git_diff");
    expect(review?.tools).not.toContain("write_file");
    expect(review?.instructions).toContain("path:line");
    expect(explore?.turns).toBe(3);
    expect(explore?.tokens).toBe(400_000);
    expect(explore?.write).toBe(false);
  });

  it("fails clearly for an unknown agent", async () => {
    const orchestrator = new Orchestrator({ agentDirs: [], runnerFn: async () => ({}) as never });
    await expect(
      orchestrator.delegate({
        agents: [subagentSpecSchema.parse({ agent: "nope", task: "Do something useful." })],
        mode: "wait",
      }),
    ).rejects.toThrow(/UNKNOWN_AGENT: no agent named 'nope'. Available: explore, review/);
  });
});

describe("checks inside a subagent folder", () => {
  let dir: string;
  let parent: SessionStore;
  let base: ToolRegistry;
  let checkCalls: Array<Record<string, unknown>>;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-agent-checks-"));
    parent = await SessionStore.create({ projectRoot: dir, baseDir: dir, model: "mock/model" });
    checkCalls = [];
    base = new ToolRegistry();
    fakeTool(base, "read_file", "R0", []);
    fakeTool(base, "write_file", "R1", []);
    fakeTool(base, "run_check", "R2", checkCalls, { status: "failed", kind: "test" });
  });
  afterEach(async () => {
    await parent.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const runner = (client: ModelClient, mode: "ask" | "yolo") =>
    createLoopSubagentRunner({
      modelClient: client,
      modelInfoFor: () => MODEL,
      baseRegistry: base,
      parentSession: parent,
      mainModel: "mock/model",
      getParentPolicy: () => ({ mode, rules: [], trusted: true }),
    });

  it("offers run_check only when the parent policy allows it, and records the runs", async () => {
    const turns: Turn[] = [
      { toolCalls: [{ id: "c1", name: "run_check", args: { kind: "test", fix: true } }] },
      { text: doneJson },
    ];
    const orchestrator = new Orchestrator({
      agentDirs: [],
      workspaceRoot: dir,
      runnerFn: runner(new ScriptClient(turns), "yolo"),
    });
    const [res] = (await orchestrator.delegate({
      agents: [subagentSpecSchema.parse({ agent: "test", task: "Run the tests and report." })],
      mode: "wait",
    })) as SubagentResult[];
    expect(res?.status).toBe("completed");
    expect(checkCalls).toEqual([{ kind: "test", fix: false }]);
    expect(res?.checks).toEqual([
      expect.objectContaining({
        status: "fail",
        command: expect.stringContaining("run_check test"),
      }),
    ]);
    expect(res?.summary).toContain("Checks in its folder: test failed");

    // The parent in ask mode would have to prompt for run_check: the subagent does not get it.
    const askClient = new ScriptClient([{ text: doneJson }]);
    const askOrch = new Orchestrator({
      agentDirs: [],
      workspaceRoot: dir,
      runnerFn: runner(askClient, "ask"),
    });
    await askOrch.delegate({
      agents: [subagentSpecSchema.parse({ agent: "test", task: "Run the tests and report." })],
      mode: "wait",
    });
    const offered = (askClient.requests[0]?.tools ?? []).map((t) => t.name);
    expect(offered).not.toContain("run_check");
  });

  it("gives writers run_check by default and readers only on request", () => {
    const names = (spec: Record<string, unknown>) =>
      buildSubagentRegistry(base, subagentSpecSchema.parse(spec), { allowed: true, log: [] })
        .list()
        .map((t) => t.contract.name);
    expect(
      names({
        role: "w",
        task: "Write something useful.",
        scope: { write: true, files: ["a.ts"], worktree: true },
      }),
    ).toContain("run_check");
    expect(names({ role: "r", task: "Read something useful." })).not.toContain("run_check");
    expect(
      names({
        role: "r",
        task: "Read something useful.",
        scope: { tools: ["read_file", "run_check"] },
      }),
    ).toContain("run_check");
  });
});
