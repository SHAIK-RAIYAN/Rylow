import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { type ContentBlock, defineToolContract, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent } from "../src/loop/agent-runner.js";
import { DoomLoopGuard } from "../src/loop/guards.js";
import { SessionStore } from "../src/session/store.js";
import { scheduleCalls } from "../src/tools/executor.js";
import { ToolRegistry } from "../src/tools/registry.js";

/**
 * Scripted Mock Client for deterministic testing of the agent loop.
 */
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
      for (let i = 0; i < turnData.toolCalls.length; i++) {
        const tc = turnData.toolCalls[i];
        if (!tc) continue;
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
      usage: {
        inputTokens: 100,
        outputTokens: 50,
      },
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

describe("AgentRunner (M1-T05 Agent loop v1)", () => {
  let tempDir: string;
  let registry: ToolRegistry;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-loop-test-"));
    registry = new ToolRegistry();

    // Register a canonical fake test tool
    registry.register({
      contract: defineToolContract({
        name: "fake_echo",
        description: "Echoes input text back",
        inputSchema: z.object({ text: z.string() }),
        outputSchema: z.object({ echoed: z.string() }),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: async (input) => ({
        ok: true,
        data: { echoed: input.text },
      }),
    });

    registry.register({
      contract: defineToolContract({
        name: "fake_write",
        description: "R1 writing tool",
        inputSchema: z.object({ file: z.string(), content: z.string() }),
        outputSchema: z.object({ bytes: z.number() }),
        risk: "R1",
        concurrencySafe: false,
      }),
      execute: async (input) => ({
        ok: true,
        data: { bytes: input.content.length },
      }),
    });
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("Scenario 1: executes a 2-turn tool call sequence and terminates with final answer", async () => {
    const mockClient = new ScriptedMockModelClient([
      {
        text: "Let me check with fake_echo.",
        toolCalls: [
          {
            id: "call_01",
            name: "fake_echo",
            args: { text: "Hello Rylow!" },
          },
        ],
      },
      {
        text: "The tool responded with Hello Rylow! Task completed successfully.",
      },
    ]);

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      model: "mock/model",
    });

    const emittedEvents: RylowEvent[] = [];

    const outcome = await runAgent(
      {
        prompt: "Echo hello to the test tool",
        model: "mock/scripted",
        projectRoot: tempDir,
        session,
        onEvent: (evt) => emittedEvents.push(evt),
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    expect(outcome.exitCode).toBe(0);
    expect(outcome.turns).toBe(2);
    expect(outcome.finalAnswer).toContain("Task completed successfully.");

    // Validate emitted events per CANONICAL_SPEC §8
    const eventTypes = emittedEvents.map((e) => e.type);
    expect(eventTypes).toContain("user.message");
    expect(eventTypes).toContain("turn.started");
    expect(eventTypes).toContain("tool.proposed");
    expect(eventTypes).toContain("tool.started");
    expect(eventTypes).toContain("tool.completed");
    expect(eventTypes).toContain("assistant.message");
    expect(eventTypes).toContain("turn.completed");

    await session.close();
  });

  it("Stop condition: stops and emits budget.exceeded when maxTurns is reached", async () => {
    // Model keeps calling tool indefinitely
    const mockClient = new ScriptedMockModelClient([
      {
        toolCalls: [{ id: "c1", name: "fake_echo", args: { text: "loop 1" } }],
      },
      {
        toolCalls: [{ id: "c2", name: "fake_echo", args: { text: "loop 2" } }],
      },
      {
        toolCalls: [{ id: "c3", name: "fake_echo", args: { text: "loop 3" } }],
      },
    ]);

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
    });

    const emittedEvents: RylowEvent[] = [];

    const outcome = await runAgent(
      {
        prompt: "Keep calling tools",
        model: "mock/scripted",
        projectRoot: tempDir,
        session,
        maxTurns: 2,
        onEvent: (evt) => emittedEvents.push(evt),
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    // P04-T07: the turn limit hands control back to the user.
    expect(outcome.status).toBe("needs_input");
    expect(outcome.exitCode).toBe(3);
    expect(outcome.turns).toBe(2);

    expect(emittedEvents.some((e) => e.type === "budget.exceeded")).toBe(true);

    await session.close();
  });

  it("Cancellation: respects turn AbortSignal and aborts cleanly with exitCode 130", async () => {
    const controller = new AbortController();

    const mockClient = new ScriptedMockModelClient([
      {
        toolCalls: [{ id: "c1", name: "fake_echo", args: { text: "cancel me" } }],
      },
    ]);

    // Abort signal before start
    controller.abort();

    const outcome = await runAgent(
      {
        prompt: "Will be cancelled immediately",
        model: "mock/scripted",
        projectRoot: tempDir,
        signal: controller.signal,
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("cancelled");
    expect(outcome.exitCode).toBe(130);
  });

  it("Doom-loop guard: blocks execution when identical action repeats", async () => {
    const guard = new DoomLoopGuard();

    // Call 1 & 2
    expect(guard.recordCall("fake_echo", { text: "same" }, true).blocked).toBe(false);
    expect(guard.recordCall("fake_echo", { text: "same" }, true).blocked).toBe(false);

    // Call 3: identical 3x triggers reflection warning (first trigger)
    const check3 = guard.recordCall("fake_echo", { text: "same" }, true);
    expect(check3.triggered).toBe(true);
    expect(check3.blocked).toBe(false);
    expect(check3.systemNotice).toBeDefined();

    // Call 4: continuing identical action triggers second trigger (blocked_loop)
    const check4 = guard.recordCall("fake_echo", { text: "same" }, true);
    expect(check4.blocked).toBe(true);
  });

  it("Tool scheduling: partitions R0 parallel runs and enforces R1+ barriers", () => {
    const calls = [
      { name: "read_1", risk: "R0" as const, concurrencySafe: true },
      { name: "read_2", risk: "R0" as const, concurrencySafe: true },
      { name: "write_1", risk: "R1" as const, concurrencySafe: false },
      { name: "read_3", risk: "R0" as const, concurrencySafe: true },
      { name: "shell_1", risk: "R2" as const, concurrencySafe: false },
    ];

    const groups = scheduleCalls(calls);
    expect(groups).toHaveLength(4);
    expect(groups[0]).toHaveLength(2); // read_1 and read_2 grouped together
    expect(groups[1]).toHaveLength(1); // write_1 barrier
    expect(groups[2]).toHaveLength(1); // read_3
    expect(groups[3]).toHaveLength(1); // shell_1 barrier
  });

  it("Approvals: asks for user approval on R1 tools and respects deny decision", async () => {
    const mockClient = new ScriptedMockModelClient([
      {
        toolCalls: [
          {
            id: "call_w1",
            name: "fake_write",
            args: { file: "test.txt", content: "data" },
          },
        ],
      },
      {
        text: "Understood that write was denied.",
      },
    ]);

    let approvalPrompted = false;

    const outcome = await runAgent(
      {
        prompt: "Write data to test.txt",
        model: "mock/scripted",
        projectRoot: tempDir,
        onApprovalRequest: async (prompt) => {
          approvalPrompted = true;
          expect(prompt.name).toBe("fake_write");
          expect(prompt.risk).toBe("R1");
          return { decision: "deny", reason: "Denied in test" };
        },
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(approvalPrompted).toBe(true);
    expect(outcome.status).toBe("done");
  });
});
