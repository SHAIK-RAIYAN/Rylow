import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, ModelInfo, NormalizedRequest, StreamEvent } from "@rylow/ai";
import {
  type ContentBlock,
  defineToolContract,
  generateEventId,
  type RylowEvent,
} from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent } from "../src/loop/agent-runner.js";
import { SqliteSessionIndex } from "../src/session/index-sqlite.js";
import { SessionIndexer } from "../src/session/indexer.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";

const MODEL: ModelInfo = {
  id: "mock/recall",
  ref: "mock/recall",
  name: "recall",
  provider: "mock",
  family: "openai-chat",
  contextWindow: 100000,
  maxOutput: 4000,
  caps: { tools: true, parallelTools: true, reasoning: false },
};

/** Turn 1 reads a file, turn 2 calls recall with `word`, turn 3 answers. */
class RecallClient implements ModelClient {
  readonly requests: NormalizedRequest[] = [];
  constructor(private readonly word: string) {}
  async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
    this.requests.push(req);
    const n = this.requests.length;
    const content: ContentBlock[] =
      n === 1
        ? [{ type: "tool_call", id: "c1", name: "read_file", args: { path: "notes.txt" } }]
        : n === 2
          ? [{ type: "tool_call", id: "c2", name: "recall", args: { query: this.word } }]
          : [{ type: "text", text: "finished" }];
    yield { type: "usage", usage: { inputTokens: 10, outputTokens: 5 } };
    yield {
      type: "end",
      stopReason: n < 3 ? "tool_use" : "end_turn",
      message: { role: "assistant", content },
    };
  }
}

describe("live recall index (P10-T04)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-recall-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("the recall tool finds a word from an earlier turn through ctx.sessionIndex", async () => {
    const index = new SqliteSessionIndex(path.join(dir, "index.db"));
    const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
    new SessionIndexer(index, session).attach();

    const registry = new ToolRegistry();
    registry.register({
      contract: defineToolContract({
        name: "read_file",
        description: "read",
        inputSchema: z.record(z.string(), z.unknown()),
        outputSchema: z.unknown(),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: async () => ({ ok: true, data: "the zanzibar protocol is documented here" }),
    });
    let recallOutput: unknown;
    registry.register({
      contract: defineToolContract({
        name: "recall",
        description: "recall",
        inputSchema: z.record(z.string(), z.unknown()),
        outputSchema: z.unknown(),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: async (input, ctx) => {
        recallOutput = ctx.sessionIndex?.searchRecall({
          query: String((input as { query?: string }).query),
          sessionId: ctx.session.sessionId,
        });
        return { ok: true, data: JSON.stringify(recallOutput) };
      },
    });

    const client = new RecallClient("zanzibar");
    const outcome = await runAgent(
      { prompt: "look around", projectRoot: dir, session, model: MODEL.id, modelInfo: MODEL },
      { modelClient: client, toolRegistry: registry, sessionIndex: index },
    );
    expect(outcome.status).toBe("done");
    const hits = (recallOutput as { hits: Array<{ snippet: string; kind: string; trust: string }> })
      .hits;
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.snippet).toContain("zanzibar");
    // Tool output rows are untrusted.
    expect(hits.some((h) => h.kind === "tool" && h.trust === "untrusted")).toBe(true);
    await session.close();
    index.close();
  });

  it("catches an index up from events.jsonl and follows later appends", async () => {
    const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
    const mk = (text: string): RylowEvent => ({
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: session.sessionId,
      agent: "main",
      type: "user.message",
      data: { text },
    });
    await session.append(mk("early quokka fact"));
    const index = new SqliteSessionIndex(":memory:");
    new SessionIndexer(index, session).attach();
    expect(index.searchRecall({ query: "quokka" }).hits.length).toBe(1);
    await session.append(mk("later wombat fact"));
    expect(index.searchRecall({ query: "wombat" }).hits.length).toBe(1);
    // Re-attaching does not duplicate rows.
    new SessionIndexer(index, session).attach();
    expect(index.searchRecall({ query: "quokka" }).hits.length).toBe(1);
    index.close();
    await session.close();
  });

  it("redacts secrets before they enter the index", async () => {
    const index = new SqliteSessionIndex(":memory:");
    const secret = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEF";
    index.indexEvent(
      {
        eventId: generateEventId(),
        sessionId: "ses_x",
        agent: "main",
        turn: 1,
        kind: "tool",
        ts: new Date().toISOString(),
        trust: "untrusted",
      },
      `config dump key=${secret} marker`,
    );
    const res = index.searchRecall({ query: "marker" });
    expect(res.hits.length).toBe(1);
    expect(JSON.stringify(res)).not.toContain(secret);
    index.close();
  });
});
