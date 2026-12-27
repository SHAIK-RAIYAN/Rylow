import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, ModelInfo, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/loop/agent-runner.js";
import { compactSystemPrompt, resolveProfile, sizeClassOf } from "../src/loop/profile.js";
import { parseTextToolCalls, textifyMessages } from "../src/loop/text-tools.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { registerFakeTool, ScriptedClient } from "./helpers/loop-harness.js";

const info = (over: Partial<ModelInfo> & { id: string }): ModelInfo => ({
  name: over.id,
  provider: "ollama",
  family: "openai-chat",
  contextWindow: 32768,
  maxOutput: 4096,
  caps: { tools: true, parallelTools: true, reasoning: false },
  ...over,
});

describe("model profile", () => {
  it("classifies by size in the id, then context window, then provider", () => {
    expect(sizeClassOf({ id: "qwen2.5-coder:7b", provider: "ollama", contextWindow: null })).toBe(
      "small",
    );
    expect(sizeClassOf({ id: "llama-3.3-70b", provider: "groq", contextWindow: 128000 })).toBe(
      "large",
    );
    expect(sizeClassOf({ id: "mystery", provider: "x", contextWindow: 8000 })).toBe("small");
    expect(sizeClassOf({ id: "claude-sonnet", provider: "anthropic", contextWindow: 200000 })).toBe(
      "large",
    );
  });

  it("small gets fewer tools, temperature 0.2 and one call per turn; full changes nothing", () => {
    const small = resolveProfile(info({ id: "phi:3b" }));
    expect(small.toolAllowlist?.has("shell")).toBe(true);
    expect(small.toolAllowlist?.has("git_worktree")).toBe(false);
    expect(small.temperature).toBe(0.2);
    expect(small.oneToolPerTurn).toBe(true);
    const full = resolveProfile(info({ id: "phi:3b" }), "full");
    expect(full.toolAllowlist).toBeNull();
    expect(full.temperature).toBeUndefined();
    const noTools = info({
      id: "x",
      caps: { tools: false, parallelTools: false, reasoning: false },
    });
    expect(resolveProfile(noTools).textTools).toBe(true);
  });

  it("compact prompt keeps the environment and drops the long guidance", () => {
    const full =
      "You are Rylow.\n\n# Environment\n- cwd\n\n# How to work\n1. a\n2. b\n\n# Communication\n- x\n\n# Project instructions\nuse tabs\n";
    const c = compactSystemPrompt(full);
    expect(c).toContain("# Environment");
    expect(c).toContain("use tabs");
    expect(c).not.toContain("# Communication");
    expect(c).toContain("ONE tool per turn");
  });
});

describe("text tool calls", () => {
  const known = (n: string) => n === "read_file";
  it("parses tagged calls, also unclosed at the end", () => {
    const r = parseTextToolCalls(
      'Let me look.\n<tool_call>{"name":"read_file","arguments":{"path":"a.ts"}}</tool_call>',
      known,
    );
    expect(r.text).toBe("Let me look.");
    expect(r.calls).toEqual([{ id: "tc_0", name: "read_file", args: { path: "a.ts" } }]);
    const open = parseTextToolCalls('<tool_call>{"name":"read_file","args":{"path":"b"}}', known);
    expect(open.calls[0]?.args).toEqual({ path: "b" });
  });
  it("parses fenced JSON only for known tools", () => {
    const ok = parseTextToolCalls(
      '```json\n{"name":"read_file","arguments":{"path":"a"}}\n```',
      known,
    );
    expect(ok.calls).toHaveLength(1);
    const other = parseTextToolCalls('```json\n{"name":"foo","bar":1}\n```', known);
    expect(other.calls).toHaveLength(0);
    expect(other.text).toContain("```json");
  });
  it("flags broken JSON instead of dropping the call", () => {
    const r = parseTextToolCalls(
      '<tool_call>{"name":"read_file", "arguments": {</tool_call>',
      known,
    );
    expect(r.calls[0]?.invalid).toBeTruthy();
  });
  it("turns history into plain text", () => {
    const out = textifyMessages([
      {
        id: "1",
        role: "assistant",
        ts: "t",
        content: [{ type: "tool_call", id: "c", name: "read_file", args: { path: "a" } }],
      },
      {
        id: "2",
        role: "tool",
        ts: "t",
        content: [
          { type: "tool_result", toolCallId: "c", name: "read_file", content: "hi", ok: true },
        ],
      },
    ] as never);
    expect(out[1]?.role).toBe("user");
    expect(JSON.stringify(out)).toContain("<tool_result");
    expect(JSON.stringify(out)).not.toContain('"type":"tool_call"');
  });
});

describe("loop with profiles", () => {
  let tempDir: string;
  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-prof-"));
  });
  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("runs a model without native tools through text calls", async () => {
    const registry = new ToolRegistry();
    let ran: unknown;
    registerFakeTool(registry, "read_file", "R0", { onExecute: (a) => (ran = a) });
    const requests: NormalizedRequest[] = [];
    let n = 0;
    const client: ModelClient = {
      async *stream(req): AsyncIterable<StreamEvent> {
        requests.push(req);
        n++;
        const text =
          n === 1
            ? 'Reading.<tool_call>{"name":"read_file","arguments":{"path":"a.ts"}}</tool_call>'
            : "All done.";
        yield { type: "start", model: req.model.id };
        // chunked mid-tag on purpose
        yield { type: "text.delta", text: text.slice(0, 20) };
        yield { type: "text.delta", text: text.slice(20) };
        yield {
          type: "end",
          stopReason: "end_turn",
          message: { role: "assistant", content: [{ type: "text", text }] },
        };
      },
    };
    const session = await SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });
    const outcome = await runAgent(
      {
        prompt: "look at a.ts",
        projectRoot: tempDir,
        session,
        model: "ollama/plain:70b",
        modelInfo: info({
          id: "plain:70b",
          caps: { tools: false, parallelTools: false, reasoning: false },
        }),
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.finalAnswer).toBe("All done.");
    expect(ran).toEqual({ path: "a.ts" });
    expect(requests[0]?.tools).toEqual([]);
    expect(requests[0]?.system.map((s) => s.text).join("")).toContain("<tool_call>");
  });

  it("gives text-tool calls ids that differ between runs of one session", async () => {
    const registry = new ToolRegistry();
    registerFakeTool(registry, "read_file", "R0");
    const makeClient = (): ModelClient => {
      let n = 0;
      return {
        async *stream(req): AsyncIterable<StreamEvent> {
          n++;
          const text =
            n === 1
              ? '<tool_call>{"name":"read_file","arguments":{"path":"a.ts"}}</tool_call>'
              : "done";
          yield { type: "start", model: req.model.id };
          yield {
            type: "end",
            stopReason: "end_turn",
            message: { role: "assistant", content: [{ type: "text", text }] },
          };
        },
      };
    };
    const session = await SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });
    const modelInfo = info({
      id: "plain:70b",
      caps: { tools: false, parallelTools: false, reasoning: false },
    });
    for (let i = 0; i < 2; i++) {
      await runAgent(
        { prompt: "look", projectRoot: tempDir, session, model: "ollama/plain:70b", modelInfo },
        { modelClient: makeClient(), toolRegistry: registry },
      );
    }
    const ids = session
      .getEvents()
      .flatMap((e) => (e.type === "tool.proposed" ? [e.data.callId] : []));
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it("small profile hides extra tools, sets temperature and runs one call per turn", async () => {
    const registry = new ToolRegistry();
    let reads = 0;
    registerFakeTool(registry, "read_file", "R0", { onExecute: () => reads++ });
    registerFakeTool(registry, "git_worktree", "R0");
    const client = new ScriptedClient([
      {
        toolCalls: [
          { id: "a", name: "read_file", args: { path: "1" } },
          { id: "b", name: "read_file", args: { path: "2" } },
        ],
      },
      { text: "done" },
    ]);
    const session = await SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });
    await runAgent(
      {
        prompt: "go",
        projectRoot: tempDir,
        session,
        model: "ollama/tiny:3b",
        modelInfo: info({ id: "tiny:3b" }),
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(client.requests[0]?.tools.map((t) => t.name)).toEqual(["read_file"]);
    expect(client.requests[0]?.temperature).toBe(0.2);
    expect(reads).toBe(1);
    const failed = session.getEvents().find((e) => e.type === "tool.failed");
    expect(failed?.type === "tool.failed" && failed.data.error).toContain("one tool per turn");
  });
});
