import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, ModelInfo, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { validateToolPairIntegrity } from "@rylow/ai";
import {
  type ContentBlock,
  createRylowError,
  defineToolContract,
  ErrorCode,
} from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { estimateTokens } from "../src/context/estimator.js";
import { effectiveWindow } from "../src/context/manager.js";
import { runAgent } from "../src/loop/agent-runner.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";

const MODEL: ModelInfo = {
  id: "mock/long",
  ref: "mock/long",
  name: "long",
  provider: "mock",
  family: "openai-chat",
  contextWindow: 64000,
  maxOutput: 4000,
  caps: { tools: true, parallelTools: true, reasoning: false },
};

const SUMMARY = JSON.stringify({
  objective: "Refactor the auth module",
  currentState: "Reading files and editing auth",
  completed: [{ text: "Read many files" }],
  filesAndSymbols: [{ path: "src/auth.ts", symbols: [], change: "edited" }],
  nextActions: ["keep reading"],
});

type Step =
  | { call: { id: string; name: string; args: Record<string, unknown> } }
  | { overflow: true };

function requestTokens(req: NormalizedRequest): number {
  return estimateTokens(JSON.stringify({ s: req.system, m: req.messages, t: req.tools }));
}

/** Main-model turns come from `plan`; tool-less requests are summarizer calls. */
class LongClient implements ModelClient {
  readonly mainRequests: NormalizedRequest[] = [];
  readonly summaryRequests: NormalizedRequest[] = [];
  private mainIndex = 0;
  constructor(private readonly plan: Step[]) {}

  async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
    if (req.tools.length === 0) {
      this.summaryRequests.push(req);
      yield { type: "text.delta", text: SUMMARY };
      return;
    }
    this.mainRequests.push(req);
    const step = this.plan[this.mainIndex];
    this.mainIndex += 1;
    if (step && "overflow" in step) {
      throw Object.assign(
        new Error("prompt is too long: 999999 tokens exceed the context window"),
        { status: 400 },
      );
    }
    const content: ContentBlock[] = [];
    if (step) {
      content.push({
        type: "tool_call",
        id: step.call.id,
        name: step.call.name,
        args: step.call.args,
      });
    } else {
      content.push({ type: "text", text: "All done." });
    }
    yield { type: "usage", usage: { inputTokens: requestTokens(req), outputTokens: 20 } };
    yield {
      type: "end",
      stopReason: step ? "tool_use" : "end_turn",
      message: { role: "assistant", content },
    };
  }
}

function registerTools(registry: ToolRegistry, bodyBytes: number) {
  const body = "lorem ipsum dolor sit amet ".repeat(Math.ceil(bodyBytes / 27)).slice(0, bodyBytes);
  registry.register({
    contract: defineToolContract({
      name: "read_file",
      description: "read",
      inputSchema: z.record(z.string(), z.unknown()),
      outputSchema: z.unknown(),
      risk: "R0",
      concurrencySafe: true,
    }),
    execute: async (input) => ({
      ok: true,
      data: `// ${String((input as { path?: string }).path)}\n${body}`,
    }),
  });
  registry.register({
    contract: defineToolContract({
      name: "write_file",
      description: "write",
      inputSchema: z.record(z.string(), z.unknown()),
      outputSchema: z.unknown(),
      risk: "R0",
      concurrencySafe: false,
    }),
    execute: async (input) => ({
      ok: true,
      data: `wrote ${String((input as { path?: string }).path)}`,
    }),
  });
}

const read = (id: string, file: string): Step => ({
  call: { id, name: "read_file", args: { path: file } },
});

describe("long sessions survive the context window (P10-T03)", () => {
  let dir: string;
  let registry: ToolRegistry;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-long-"));
    registry = new ToolRegistry();
    registerTools(registry, 20 * 1024);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("200 large reads stay inside the window, compact, and keep objective and edited files", async () => {
    const plan: Step[] = [];
    for (let i = 0; i < 200; i++) {
      if (i === 5) {
        plan.push({ call: { id: `w${i}`, name: "write_file", args: { path: "src/auth.ts" } } });
      } else if (i === 6) {
        plan.push({ call: { id: `w${i}`, name: "write_file", args: { path: "src/session.ts" } } });
      } else {
        plan.push(read(`r${i}`, `src/f${i}.ts`));
      }
    }
    const client = new LongClient(plan);
    const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
    const outcome = await runAgent(
      {
        prompt: "Refactor the auth module to use sessions",
        projectRoot: dir,
        session,
        model: MODEL.id,
        modelInfo: MODEL,
        maxOutputTokens: 4000,
        maxTurns: 300,
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("done");

    const effective = effectiveWindow(MODEL, 4000);
    for (const req of client.mainRequests) {
      expect(requestTokens(req)).toBeLessThanOrEqual(effective);
    }
    const compacted = session.getEvents().filter((e) => e.type === "context.compacted");
    expect(compacted.length).toBeGreaterThan(0);
    expect(client.summaryRequests.length).toBeGreaterThan(0);

    const last = client.mainRequests.at(-1);
    // The ledger rides in the per-turn block at the end of the request, not in the cached system prefix.
    const lastMsg = last?.messages.at(-1);
    const tail = (lastMsg?.content ?? []).map((b) => (b.type === "text" ? b.text : "")).join("\n");
    expect(tail).toContain("Refactor the auth module to use sessions");
    expect(tail).toContain("src/auth.ts");
    expect(tail).toContain("src/session.ts");
    const sys = (last?.system ?? []).map((b) => b.text).join("\n");
    expect(sys).not.toContain("Refactor the auth module to use sessions");
    expect(last?.system.every((b) => b.cacheHint)).toBe(true);
    expect(validateToolPairIntegrity(session.getState().messages).errors).toEqual([]);
    // The model-visible history really got shorter.
    expect(session.getState().messages.length).toBeLessThan(400);
    await session.close();
  }, 120_000);

  it("recovers from a provider context-overflow error by compacting and continuing", async () => {
    const plan: Step[] = [];
    for (let i = 0; i < 4; i++) plan.push(read(`r${i}`, `f${i}.ts`));
    plan.push({ overflow: true });
    plan.push(read("r9", "f9.ts"));
    const client = new LongClient(plan);
    const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
    const outcome = await runAgent(
      {
        prompt: "inspect everything",
        projectRoot: dir,
        session,
        model: MODEL.id,
        modelInfo: MODEL,
        maxOutputTokens: 4000,
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("done");
    expect(session.getEvents().some((e) => e.type === "context.compacted")).toBe(true);
    expect(validateToolPairIntegrity(session.getState().messages).errors).toEqual([]);
    await session.close();
  });

  it("stops with a clear error when a second overflow follows the compaction", async () => {
    const plan: Step[] = [
      read("r0", "a"),
      read("r1", "b"),
      read("r2", "c"),
      { overflow: true },
      { overflow: true },
    ];
    const client = new LongClient(plan);
    const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
    const outcome = await runAgent(
      {
        prompt: "go",
        projectRoot: dir,
        session,
        model: MODEL.id,
        modelInfo: MODEL,
        maxOutputTokens: 4000,
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("error");
    const err = outcome.events.find(
      (e) => e.type === "error.raised" && e.data.severity !== "warning",
    );
    expect(JSON.stringify(err)).toContain(ErrorCode.CONTEXT_OVERFLOW);
    await session.close();
  });

  it("keeps the original history and fails loudly when the summarizer call fails", async () => {
    const small = { ...MODEL, contextWindow: 24000, maxOutput: 2000 };
    registry = new ToolRegistry();
    registerTools(registry, 8 * 1024);
    const plan: Step[] = Array.from({ length: 150 }, (_, i) => read(`r${i}`, `f${i}.ts`));
    const client = new LongClient(plan);
    const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
    const failing = async (): Promise<string> => {
      throw createRylowError({
        code: ErrorCode.CONTEXT_OVERFLOW,
        class: "context",
        userMessage: "x",
      });
    };
    const outcome = await runAgent(
      {
        prompt: "go",
        projectRoot: dir,
        session,
        model: MODEL.id,
        modelInfo: small,
        maxOutputTokens: 2000,
        maxTurns: 200,
      },
      { modelClient: client, toolRegistry: registry, summarizer: failing },
    );
    expect(session.getEvents().some((e) => e.type === "context.compacted")).toBe(false);
    expect(outcome.status).toBe("error");
    const warned = session
      .getEvents()
      .some(
        (e) => e.type === "error.raised" && JSON.stringify(e.data).includes("compaction failed"),
      );
    expect(warned).toBe(true);
    await session.close();
  }, 60_000);
});
