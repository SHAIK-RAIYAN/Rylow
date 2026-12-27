import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { type ContentBlock, defineToolContract, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent } from "../../src/loop/agent-runner.js";
import { DoomLoopGuard } from "../../src/loop/guards.js";
import { SessionStore } from "../../src/session/store.js";
import { ToolRegistry } from "../../src/tools/registry.js";

class ScriptedMockModelClient implements ModelClient {
  private readonly turns: Array<{
    text?: string;
    toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
  }>;
  private currentTurn = 0;

  constructor(
    turns: Array<{
      text?: string;
      toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
    }>,
  ) {
    this.turns = turns;
  }

  async *stream(_req: NormalizedRequest, _signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const turnData = this.turns[this.currentTurn] ?? {
      text: "Default final answer",
    };
    this.currentTurn += 1;

    yield { type: "start", model: "mock-model" };

    if (turnData.text) {
      yield { type: "text.delta", text: turnData.text };
    }

    const content: ContentBlock[] = [];
    if (turnData.text) {
      content.push({ type: "text", text: turnData.text });
    }

    if (turnData.toolCalls) {
      for (const tc of turnData.toolCalls) {
        content.push({
          type: "tool_call",
          id: tc.id,
          name: tc.name,
          args: tc.args,
        });
      }
    }

    yield {
      type: "usage",
      usage: { inputTokens: 100, outputTokens: 50 },
    };

    yield {
      type: "end",
      stopReason: turnData.toolCalls?.length ? "tool_use" : "end_turn",
      message: {
        role: "assistant",
        content,
      },
    };
  }
}

describe("Integration Scenario 12: Doom-Loop Guard (M2-T08)", () => {
  let tempDir: string;
  let registry: ToolRegistry;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-doom-loop-"));
    registry = new ToolRegistry();
  });

  afterEach(async () => {
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("injects warning on 3rd identical call and blocks with exit code 4 on 4th repeat", async () => {
    let callCount = 0;

    registry.register({
      contract: defineToolContract({
        name: "failing_tool",
        description: "A tool that keeps repeating",
        inputSchema: z.object({ query: z.string() }),
        outputSchema: z.object({ result: z.string() }),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: async () => {
        callCount += 1;
        return { ok: false, error: "Tool failed with deadlock" };
      },
    });

    // 4 consecutive identical calls
    const client = new ScriptedMockModelClient([
      {
        toolCalls: [
          { id: "c1", name: "failing_tool", args: { query: "select * from non_existent" } },
        ],
      },
      {
        toolCalls: [
          { id: "c2", name: "failing_tool", args: { query: "select * from non_existent" } },
        ],
      },
      {
        toolCalls: [
          { id: "c3", name: "failing_tool", args: { query: "select * from non_existent" } },
        ],
      },
      {
        toolCalls: [
          { id: "c4", name: "failing_tool", args: { query: "select * from non_existent" } },
        ],
      },
      {
        toolCalls: [
          { id: "c5", name: "failing_tool", args: { query: "select * from non_existent" } },
        ],
      },
    ]);

    const session = await SessionStore.create({
      projectRoot: tempDir,
      model: "mock/scripted",
      mode: "auto",
    });

    const collectedEvents: RylowEvent[] = [];

    const outcome = await runAgent(
      {
        prompt: "Investigate database table",
        projectRoot: tempDir,
        session,
        onEvent: (e) => collectedEvents.push(e),
      },
      {
        modelClient: client,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("blocked_loop");
    expect(outcome.exitCode).toBe(4);
    // notice on 3rd, synthetic "you are repeating" result on 4th, stop on 5th (nobody to ask)
    expect(callCount).toBe(5);

    // Verify warning was injected on 3rd call
    const warningEvent = collectedEvents.find(
      (e) =>
        e.type === "user.message" &&
        e.data.text.includes("Repeated identical action or failure pattern detected"),
    );
    expect(warningEvent).toBeDefined();

    // Verify agent.failed was emitted on 4th call
    const failedEvent = collectedEvents.find((e) => e.type === "agent.failed");
    expect(failedEvent).toBeDefined();
    expect(failedEvent?.data.error).toContain("Doom-loop guard triggered");
  });

  it("detects A/B cyclic repetitions in DoomLoopGuard unit logic", () => {
    const guard = new DoomLoopGuard();

    // A B A B A B
    guard.recordCall("tool_a", { param: 1 }, true);
    guard.recordCall("tool_b", { param: 2 }, true);
    guard.recordCall("tool_a", { param: 1 }, true);
    guard.recordCall("tool_b", { param: 2 }, true);
    guard.recordCall("tool_a", { param: 1 }, true);
    const trigger = guard.recordCall("tool_b", { param: 2 }, true);

    expect(trigger.triggered).toBe(true);
    expect(trigger.blocked).toBe(false);
    expect(trigger.reason).toBe("repeating_cycle");

    // Second trigger blocks
    const secondTrigger = guard.recordCall("tool_a", { param: 1 }, true);
    expect(secondTrigger.blocked).toBe(true);
  });

  it("exempts process_status and process_wait polling tools from identical args guard", () => {
    const guard = new DoomLoopGuard();

    // Polling process_status 10 times in a row should never trigger doom loop
    for (let i = 0; i < 10; i++) {
      const res = guard.recordCall("process_status", { pid: 1234 }, true);
      expect(res.triggered).toBe(false);
      expect(res.blocked).toBe(false);
    }

    // Same for process_wait
    for (let i = 0; i < 10; i++) {
      const res = guard.recordCall("process_wait", { pid: 1234, timeoutMs: 1000 }, true);
      expect(res.triggered).toBe(false);
      expect(res.blocked).toBe(false);
    }
  });
});
