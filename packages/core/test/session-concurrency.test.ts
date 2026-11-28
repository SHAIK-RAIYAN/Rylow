import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { type ContentBlock, defineToolContract } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent } from "../src/loop/agent-runner.js";
import { SessionStore } from "../src/session/store.js";
import { ToolExecutor } from "../src/tools/executor.js";
import { ToolRegistry } from "../src/tools/registry.js";

class ParallelReadMockClient implements ModelClient {
  private turn = 0;
  constructor(private readonly filePaths: string[]) {}

  async *stream(_req: NormalizedRequest, _signal?: AbortSignal): AsyncIterable<StreamEvent> {
    this.turn += 1;
    yield { type: "start", model: "mock-model" };

    if (this.turn === 1) {
      const content: ContentBlock[] = this.filePaths.map((filePath, idx) => ({
        type: "tool_call",
        id: `call_read_${idx + 1}`,
        name: "read_file",
        args: { path: filePath },
      }));
      yield { type: "usage", usage: { inputTokens: 100, outputTokens: 80 } };
      yield {
        type: "end",
        stopReason: "tool_use",
        message: { role: "assistant", content },
      };
      return;
    }

    const answer = "All 8 files read cleanly.";
    yield { type: "text.delta", text: answer };
    yield { type: "usage", usage: { inputTokens: 120, outputTokens: 20 } };
    yield {
      type: "end",
      stopReason: "end_turn",
      message: { role: "assistant", content: [{ type: "text", text: answer }] },
    };
  }
}

describe("Session concurrency & store serialization (P04-T01)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-session-conc-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("serializes 8 parallel read_file tool calls with zero duplicate or lost events", async () => {
    const filePaths: string[] = [];
    for (let i = 0; i < 8; i++) {
      const p = path.join(tempDir, `file-${i}.txt`);
      await fs.writeFile(p, `content-${i}`, "utf8");
      filePaths.push(p);
    }

    let inFlight = 0;
    let maxInFlight = 0;
    const registry = new ToolRegistry();
    registry.register({
      contract: defineToolContract({
        name: "read_file",
        description: "Reads a test file",
        inputSchema: z.object({ path: z.string().describe("File path") }),
        outputSchema: z.object({ content: z.string() }),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: async (input) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          // Stagger durations so fsync boundaries overlap if unserialized
          await new Promise((r) => setTimeout(r, 15));
          const content = await fs.readFile(input.path, "utf8");
          return { ok: true, data: { content } };
        } finally {
          inFlight -= 1;
        }
      },
    });

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      model: "mock-model",
      mode: "auto",
    });

    const outcome = await runAgent(
      {
        prompt: "Read all 8 files",
        projectRoot: tempDir,
        session,
      },
      {
        modelClient: new ParallelReadMockClient(filePaths),
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBeGreaterThan(1);

    const liveIds = session.getEvents().map((e) => e.id);
    const { id: sessionId, projectId } = session.getState().meta;
    await session.close();

    const warnings: string[] = [];
    const reopened = await SessionStore.open({
      baseDir: tempDir,
      projectId,
      sessionId,
      onWarning: (msg) => warnings.push(msg),
    });

    const reopenedEvents = reopened.getEvents();
    const reopenedIds = reopenedEvents.map((e) => e.id);
    const uniqueIds = new Set(reopenedIds);

    expect(warnings).toEqual([]);
    expect(uniqueIds.size).toBe(reopenedIds.length);
    expect(reopenedIds).toEqual(liveIds);

    const completedCalls = reopenedEvents.filter((e) => e.type === "tool.completed");
    expect(completedCalls).toHaveLength(8);

    // Every append happened strictly in increasing timestamp / logical sequence without interleaving
    for (let i = 1; i < reopenedEvents.length; i++) {
      const prev = reopenedEvents[i - 1];
      const curr = reopenedEvents[i];
      if (!prev || !curr) continue;
      expect(Date.parse(curr.ts)).toBeGreaterThanOrEqual(Date.parse(prev.ts));
    }

    await reopened.close();
  });

  it("awaits async callbacks and propagates callback errors instead of unhandled rejections", async () => {
    const registry = new ToolRegistry();
    registry.register({
      contract: defineToolContract({
        name: "read_file",
        description: "Reads a test file",
        inputSchema: z.object({ path: z.string() }),
        outputSchema: z.object({ content: z.string() }),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: async () => ({ ok: true, data: { content: "ok" } }),
    });

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      model: "mock-model",
    });

    const executor = new ToolExecutor(registry);
    let callbackCompleted = false;

    await executor.executeAll(
      [{ callId: "c1", name: "read_file", args: { path: "a" }, risk: "R0", concurrencySafe: true }],
      session,
      tempDir,
      new AbortController().signal,
      undefined,
      async () => {
        await new Promise((r) => setTimeout(r, 10));
        callbackCompleted = true;
      },
    );

    expect(callbackCompleted).toBe(true);

    await expect(
      executor.executeAll(
        [
          {
            callId: "c2",
            name: "read_file",
            args: { path: "b" },
            risk: "R0",
            concurrencySafe: true,
          },
        ],
        session,
        tempDir,
        new AbortController().signal,
        undefined,
        async () => {
          throw new Error("append boom");
        },
      ),
    ).rejects.toThrow("append boom");

    await session.close();
  });
});
