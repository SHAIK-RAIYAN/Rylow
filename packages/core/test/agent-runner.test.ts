import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { validateToolPairIntegrity } from "@rylow/ai";
import { type ContentBlock, defineToolContract, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent } from "../src/loop/agent-runner.js";
import { DoomLoopGuard } from "../src/loop/guards.js";
import type { PolicyRule } from "../src/policy/types.js";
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
    costUsd?: number;
  }>;
  private currentTurn = 0;

  constructor(
    turns: Array<{
      text?: string;
      toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
      costUsd?: number;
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
        costUsd: turnData.costUsd,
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
      model: "mock-model",
    });

    const emittedEvents: RylowEvent[] = [];

    const outcome = await runAgent(
      {
        prompt: "Echo hello to the test tool",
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

  it("P04-T07: returns needs_input with notice when maxTurns is reached", async () => {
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

    expect(outcome.status).toBe("needs_input");
    expect(outcome.exitCode).toBe(0);
    expect(outcome.turns).toBe(2);
    expect(outcome.finalAnswer).toBe('Reached the turn limit (2). Say "continue" to keep going.');

    const noticeEvt = outcome.events.find(
      (e) =>
        e.type === "assistant.message" &&
        (e.data as { content?: Array<{ type: string; text?: string }> })?.content?.[0]?.text ===
          'Reached the turn limit (2). Say "continue" to keep going.',
    );
    expect(noticeEvt).toBeDefined();

    await session.close();
  });

  it("P04-T07: stops with budget_exceeded when maxCostUsd is exceeded", async () => {
    const mockClient = new ScriptedMockModelClient([
      {
        costUsd: 0.15,
        toolCalls: [{ id: "c1", name: "fake_echo", args: { text: "tool 1" } }],
      },
    ]);

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
    });

    const emittedEvents: RylowEvent[] = [];

    const outcome = await runAgent(
      {
        prompt: "Run expensive call",
        projectRoot: tempDir,
        session,
        maxCostUsd: 0.1, // Cap is lower than 0.15
        onEvent: (evt) => emittedEvents.push(evt),
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("budget_exceeded");
    expect(outcome.exitCode).toBe(5);
    expect(emittedEvents.some((e) => e.type === "budget.exceeded")).toBe(true);

    const costEvt = emittedEvents.find(
      (e) => e.type === "budget.exceeded" && (e.data as { metric?: string }).metric === "cost",
    );
    expect(costEvt).toBeDefined();
    const costData = costEvt?.data as { used?: number } | undefined;
    expect(costData?.used).toBeGreaterThanOrEqual(0.15);

    await session.close();
  });

  it("P04-T08: batches doom-loop notices as a single user message after all turn tool results", async () => {
    registry.register({
      contract: defineToolContract({
        name: "parallel_read",
        description: "Concurrent read",
        inputSchema: z.object({ id: z.number() }),
        outputSchema: z.object({ done: z.boolean() }),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: async () => ({ ok: true, data: { done: true } }),
    });

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
    });

    // Turn 1: 1st identical call
    // Turn 2: 2nd identical call
    // Turn 3: 3 parallel calls, the first is 3rd identical -> triggers doom loop systemNotice!
    const mockClient = new ScriptedMockModelClient([
      {
        toolCalls: [{ id: "c1", name: "parallel_read", args: { id: 1 } }],
      },
      {
        toolCalls: [{ id: "c2", name: "parallel_read", args: { id: 1 } }],
      },
      {
        toolCalls: [
          { id: "c3_1", name: "parallel_read", args: { id: 1 } },
          { id: "c3_2", name: "parallel_read", args: { id: 2 } },
          { id: "c3_3", name: "parallel_read", args: { id: 3 } },
        ],
      },
      {
        text: "Summary after notice",
      },
    ]);

    const outcome = await runAgent(
      {
        prompt: "Run parallel calls",
        projectRoot: tempDir,
        session,
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");

    // In session.getState().messages:
    // In turn 3:
    // We expect:
    // assistant (tool calls c3_1, c3_2, c3_3)
    // tool (c3_1)
    // tool (c3_2)
    // tool (c3_3)
    // user (Repeated identical action or failure pattern detected...)
    const messages = session.getState().messages;
    const turn3AssistantIdx = messages.findIndex(
      (m) =>
        m.role === "assistant" &&
        m.content.some((c) => c.type === "tool_call" && (c as { id: string }).id === "c3_1"),
    );
    expect(turn3AssistantIdx).toBeGreaterThanOrEqual(0);

    const mTurn3Assistant = messages[turn3AssistantIdx];
    const mTool1 = messages[turn3AssistantIdx + 1];
    const mTool2 = messages[turn3AssistantIdx + 2];
    const mTool3 = messages[turn3AssistantIdx + 3];
    const mUserNotice = messages[turn3AssistantIdx + 4];

    expect(mTurn3Assistant?.role).toBe("assistant");
    expect(mTool1?.role).toBe("tool");
    expect(mTool2?.role).toBe("tool");
    expect(mTool3?.role).toBe("tool");
    expect(mUserNotice?.role).toBe("user");
    expect((mUserNotice?.content[0] as { text?: string })?.text).toContain(
      "Repeated identical action or failure pattern detected",
    );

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
    expect(
      outcome.events.some(
        (e) =>
          e.type === "turn.completed" && (e.data as { status?: string }).status === "cancelled",
      ),
    ).toBe(true);
    expect(outcome.events.some((e) => e.type === "assistant.delta")).toBe(false);
  });

  it("P04-T09: aborting mid-stream emits turn.completed cancelled and drops assistant.delta from collectedEvents", async () => {
    const controller = new AbortController();

    // A model client that aborts after yielding first text delta
    const abortingClient: ModelClient = {
      async *stream(_req: NormalizedRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
        yield { type: "start", model: "mock-model" };
        yield { type: "text.delta", text: "streaming partial text..." };
        controller.abort();
        if (signal?.aborted) {
          const err = new Error("This operation was aborted");
          err.name = "AbortError";
          throw err;
        }
        yield { type: "text.delta", text: "more text" };
      },
    };

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
    });

    const outcome = await runAgent(
      {
        prompt: "Stream and abort",
        projectRoot: tempDir,
        session,
        signal: controller.signal,
      },
      {
        modelClient: abortingClient,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("cancelled");
    expect(outcome.exitCode).toBe(130);
    expect(
      outcome.events.some(
        (e) =>
          e.type === "turn.completed" && (e.data as { status?: string }).status === "cancelled",
      ),
    ).toBe(true);
    expect(outcome.events.some((e) => e.type === "assistant.delta")).toBe(false);

    await session.close();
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

  it("P04-T03: plan-mode edit denial emits POLICY_DENIED tool_result, adapts, and preserves tool-pair integrity", async () => {
    registry.register({
      contract: defineToolContract({
        name: "write_file",
        description: "Write file",
        inputSchema: z.object({ path: z.string(), content: z.string() }),
        outputSchema: z.object({ bytes: z.number() }),
        risk: "R1",
        concurrencySafe: false,
      }),
      execute: async (input) => ({ ok: true, data: { bytes: input.content.length } }),
    });

    const mockClient = new ScriptedMockModelClient([
      {
        toolCalls: [
          {
            id: "call_write_plan",
            name: "write_file",
            args: { path: "foo.ts", content: "hello" },
          },
        ],
      },
      {
        text: "Since we are in plan mode, here is the implementation plan.",
      },
    ]);

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      model: "mock-model",
      mode: "plan",
    });

    const outcome = await runAgent(
      {
        prompt: "Update foo.ts",
        projectRoot: tempDir,
        session,
        mode: "plan",
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    expect(outcome.finalAnswer).toContain("plan");

    const failedEvt = outcome.events.find((e) => e.type === "tool.failed");
    expect(failedEvt).toBeDefined();
    if (failedEvt?.type === "tool.failed") {
      expect(failedEvt.data.error).toContain("POLICY_DENIED");
      expect(failedEvt.data.error).toContain(
        "You are in plan mode: produce a plan instead of editing.",
      );
    }

    const integrity = validateToolPairIntegrity(session.getState().messages);
    expect(integrity.valid).toBe(true);
    expect(integrity.errors).toEqual([]);

    await session.close();
  });

  it("P04-T03: stops with policy_denied after 3 consecutive denials and completes all proposed call results", async () => {
    registry.register({
      contract: defineToolContract({
        name: "write_file",
        description: "Write file",
        inputSchema: z.object({ path: z.string(), content: z.string() }),
        outputSchema: z.object({ bytes: z.number() }),
        risk: "R1",
        concurrencySafe: false,
      }),
      execute: async (input) => ({ ok: true, data: { bytes: input.content.length } }),
    });

    const mockClient = new ScriptedMockModelClient([
      {
        toolCalls: [
          { id: "c1", name: "write_file", args: { path: "a.ts", content: "1" } },
          { id: "c2", name: "write_file", args: { path: "b.ts", content: "2" } },
        ],
      },
      {
        toolCalls: [
          { id: "c3", name: "write_file", args: { path: "c.ts", content: "3" } },
          { id: "c4", name: "fake_echo", args: { text: "after 3rd denial" } },
        ],
      },
    ]);

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      model: "mock-model",
      mode: "plan",
    });

    const outcome = await runAgent(
      {
        prompt: "Keep writing",
        projectRoot: tempDir,
        session,
        mode: "plan",
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("policy_denied");
    expect(outcome.exitCode).toBe(6);

    const integrity = validateToolPairIntegrity(session.getState().messages);
    expect(integrity.valid).toBe(true);
    expect(integrity.errors).toEqual([]);

    await session.close();
  });

  it("P04-T03: preserves tool-pair integrity when cancelled mid-approval", async () => {
    const controller = new AbortController();
    const mockClient = new ScriptedMockModelClient([
      {
        toolCalls: [
          { id: "cw_1", name: "fake_write", args: { file: "x.txt", content: "hi" } },
          { id: "cw_2", name: "fake_echo", args: { text: "never reached" } },
        ],
      },
    ]);

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      model: "mock-model",
      mode: "ask",
    });

    const outcome = await runAgent(
      {
        prompt: "Cancel during approval",
        projectRoot: tempDir,
        session,
        mode: "ask",
        signal: controller.signal,
        onApprovalRequest: async () => {
          controller.abort();
          return { decision: "approve_once" };
        },
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("cancelled");
    expect(outcome.exitCode).toBe(130);

    const integrity = validateToolPairIntegrity(session.getState().messages);
    expect(integrity.valid).toBe(true);
    expect(integrity.errors).toEqual([]);

    await session.close();
  });

  it("P04-T04: fails closed with NEEDS_APPROVAL when policy requires ask and no approval handler is present", async () => {
    let executed = false;
    registry.register({
      contract: defineToolContract({
        name: "test_mutate",
        description: "Mutate",
        inputSchema: z.object({ target: z.string() }),
        outputSchema: z.object({ done: z.boolean() }),
        risk: "R1",
        concurrencySafe: false,
      }),
      execute: async () => {
        executed = true;
        return { ok: true, data: { done: true } };
      },
    });

    const mockClient = new ScriptedMockModelClient([
      {
        toolCalls: [{ id: "call_m1", name: "test_mutate", args: { target: "a" } }],
      },
      {
        text: "I see approval was missing.",
      },
    ]);

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      model: "mock-model",
      mode: "ask",
    });

    const outcome = await runAgent(
      {
        prompt: "Run mutation without handler",
        projectRoot: tempDir,
        session,
        mode: "ask",
        // onApprovalRequest is intentionally undefined
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(executed).toBe(false);
    expect(outcome.status).toBe("done");

    const failedEvt = outcome.events.find((e) => e.type === "tool.failed");
    expect(failedEvt).toBeDefined();
    if (failedEvt?.type === "tool.failed") {
      expect(failedEvt.data.code).toBe("NEEDS_APPROVAL");
      expect(failedEvt.data.error).toContain("NEEDS_APPROVAL: no approval handler");
    }

    const integrity = validateToolPairIntegrity(session.getState().messages);
    expect(integrity.valid).toBe(true);

    await session.close();
  });

  it("P04-T04: treats 'edit' approval decision as deny and does not execute tool", async () => {
    let executed = false;
    registry.register({
      contract: defineToolContract({
        name: "test_edit_tool",
        description: "Edit tool",
        inputSchema: z.object({ cmd: z.string() }),
        outputSchema: z.object({ done: z.boolean() }),
        risk: "R1",
        concurrencySafe: false,
      }),
      execute: async () => {
        executed = true;
        return { ok: true, data: { done: true } };
      },
    });

    const mockClient = new ScriptedMockModelClient([
      {
        toolCalls: [{ id: "call_e1", name: "test_edit_tool", args: { cmd: "rm something" } }],
      },
      {
        text: "User wanted to edit the action.",
      },
    ]);

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      model: "mock-model",
      mode: "ask",
    });

    const outcome = await runAgent(
      {
        prompt: "Run action",
        projectRoot: tempDir,
        session,
        mode: "ask",
        onApprovalRequest: async () => {
          return { decision: "edit" };
        },
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(executed).toBe(false);
    expect(outcome.status).toBe("done");

    const failedEvt = outcome.events.find((e) => e.type === "tool.failed");
    expect(failedEvt).toBeDefined();
    if (failedEvt?.type === "tool.failed") {
      expect(failedEvt.data.error).toContain("User chose to edit this action instead");
    }

    const integrity = validateToolPairIntegrity(session.getState().messages);
    expect(integrity.valid).toBe(true);

    await session.close();
  });

  it("P04-T04: honors dynamic session rules from getRules so second identical call does not prompt", async () => {
    let executedCount = 0;
    registry.register({
      contract: defineToolContract({
        name: "shell",
        description: "Shell tool",
        inputSchema: z.object({ command: z.string() }),
        outputSchema: z.object({ stdout: z.string() }),
        risk: "R2",
        concurrencySafe: false,
      }),
      execute: async (input) => {
        executedCount += 1;
        return { ok: true, data: { stdout: `ok: ${input.command}` } };
      },
    });

    const mockClient = new ScriptedMockModelClient([
      {
        toolCalls: [{ id: "call_s1", name: "shell", args: { command: "npm test" } }],
      },
      {
        toolCalls: [{ id: "call_s2", name: "shell", args: { command: "npm test" } }],
      },
      {
        text: "Finished both shell executions.",
      },
    ]);

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      model: "mock-model",
      mode: "ask",
    });

    let promptCount = 0;
    const dynamicSessionRules: PolicyRule[] = [];

    const outcome = await runAgent(
      {
        prompt: "Run npm test twice",
        projectRoot: tempDir,
        session,
        mode: "ask",
        getRules: () => dynamicSessionRules,
        onApprovalRequest: async (p) => {
          promptCount += 1;
          // Store session rule
          dynamicSessionRules.push({
            effect: "allow",
            tool: p.name,
            pattern: p.args.command as string,
            scope: "session",
          });
          return { decision: "approve_session" };
        },
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    expect(executedCount).toBe(2);
    // Crucial: promptCount must be 1, because the second call matched the dynamic session rule!
    expect(promptCount).toBe(1);

    await session.close();
  });

  it("P04-T04: untrusted workspace with mode auto forces ask and requires approval for R1 tool", async () => {
    let executed = false;
    let approvalPrompted = false;

    registry.register({
      contract: defineToolContract({
        name: "test_untrusted_write",
        description: "Write tool",
        inputSchema: z.object({ file: z.string() }),
        outputSchema: z.object({ ok: z.boolean() }),
        risk: "R1",
        concurrencySafe: false,
      }),
      execute: async () => {
        executed = true;
        return { ok: true, data: { ok: true } };
      },
    });

    const mockClient = new ScriptedMockModelClient([
      {
        toolCalls: [{ id: "call_u1", name: "test_untrusted_write", args: { file: "test.txt" } }],
      },
      {
        text: "Untrusted write complete.",
      },
    ]);

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      model: "mock-model",
      mode: "auto",
    });

    const outcome = await runAgent(
      {
        prompt: "Write in untrusted workspace",
        projectRoot: tempDir,
        session,
        mode: "auto",
        isTrusted: false,
        onApprovalRequest: async (p) => {
          approvalPrompted = true;
          expect(p.name).toBe("test_untrusted_write");
          return { decision: "approve_once" };
        },
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    // In normal auto mode, R1 would NOT prompt. Because isTrusted=false, it prompted like ask!
    expect(approvalPrompted).toBe(true);
    expect(executed).toBe(true);

    await session.close();
  });

  it("P04-T06: verifies after edit on Run 1 with events, and skips checks on Run 2 when Q&A only", async () => {
    let checkRunCount = 0;
    registry.register({
      contract: defineToolContract({
        name: "run_check",
        description: "Run checks",
        inputSchema: z.object({ kind: z.string() }),
        outputSchema: z.object({ status: z.string() }),
        risk: "R2",
        concurrencySafe: false,
      }),
      execute: async () => {
        checkRunCount += 1;
        return {
          ok: true,
          data: { status: "passed", failures: [], summary: { failed: 0 } },
        };
      },
    });

    registry.register({
      contract: defineToolContract({
        name: "edit_file",
        description: "Edit file",
        inputSchema: z.object({ path: z.string(), content: z.string() }),
        outputSchema: z.object({ path: z.string(), bytes: z.number() }),
        risk: "R1",
        concurrencySafe: false,
      }),
      execute: async (input) => ({
        ok: true,
        data: { path: input.path, bytes: input.content.length },
      }),
    });

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      model: "mock-model",
      mode: "auto",
    });

    // Run 1: edits a file
    const client1 = new ScriptedMockModelClient([
      {
        toolCalls: [
          { id: "c_edit", name: "edit_file", args: { path: "src/main.ts", content: "code" } },
        ],
      },
      {
        text: "Edited successfully.",
      },
    ]);

    const outcome1 = await runAgent(
      {
        prompt: "Edit src/main.ts",
        projectRoot: tempDir,
        session,
        mode: "auto",
        checks: { verifyKinds: ["typecheck"] },
        onApprovalRequest: async () => ({ decision: "approve_once" }),
      },
      {
        modelClient: client1,
        toolRegistry: registry,
      },
    );

    expect(outcome1.status).toBe("done");
    expect(checkRunCount).toBe(1);

    // Assert checks emit tool.proposed and tool.completed
    const checkProposed = outcome1.events.find(
      (e) => e.type === "tool.proposed" && (e.data as { name?: string }).name === "run_check",
    );
    const checkCompleted = outcome1.events.find(
      (e) => e.type === "tool.completed" && (e.data as { name?: string }).name === "run_check",
    );
    expect(checkProposed).toBeDefined();
    expect(checkCompleted).toBeDefined();

    // Run 2: Q&A only on same session
    const client2 = new ScriptedMockModelClient([
      {
        text: "Here is the explanation without editing any file.",
      },
    ]);

    const outcome2 = await runAgent(
      {
        prompt: "Explain what changed",
        projectRoot: tempDir,
        session,
        mode: "auto",
        checks: { verifyKinds: ["typecheck"] },
        onApprovalRequest: async () => ({ decision: "approve_once" }),
      },
      {
        modelClient: client2,
        toolRegistry: registry,
      },
    );

    expect(outcome2.status).toBe("done");
    // checkRunCount should still be 1 (no run_check calls in Run 2!)
    expect(checkRunCount).toBe(1);

    await session.close();
  });

  it("P04-T06: does not run checks in plan mode", async () => {
    let checkRunCount = 0;
    registry.register({
      contract: defineToolContract({
        name: "run_check",
        description: "Run checks",
        inputSchema: z.object({ kind: z.string() }),
        outputSchema: z.object({ status: z.string() }),
        risk: "R2",
        concurrencySafe: false,
      }),
      execute: async () => {
        checkRunCount += 1;
        return { ok: true, data: { status: "passed" } };
      },
    });

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      model: "mock-model",
      mode: "plan",
    });

    const client = new ScriptedMockModelClient([
      {
        text: "Here is the plan.",
      },
    ]);

    const outcome = await runAgent(
      {
        prompt: "Plan the refactoring",
        projectRoot: tempDir,
        session,
        mode: "plan",
        checks: { verifyKinds: ["typecheck", "test"] },
      },
      {
        modelClient: client,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    expect(checkRunCount).toBe(0);

    await session.close();
  });

  it("P04-T10: emits error.raised warning when checkpoint creation fails and continues tool execution", async () => {
    registry.register({
      contract: defineToolContract({
        name: "edit_file",
        description: "Edit file",
        inputSchema: z.object({ path: z.string(), content: z.string() }),
        outputSchema: z.object({ path: z.string(), bytes: z.number() }),
        risk: "R1",
        concurrencySafe: false,
      }),
      execute: async (input) => ({
        ok: true,
        data: { path: input.path, bytes: input.content.length },
      }),
    });

    const mockClient = new ScriptedMockModelClient([
      {
        toolCalls: [
          { id: "c1", name: "edit_file", args: { path: "src/main.ts", content: "code" } },
        ],
      },
      {
        text: "Finished editing.",
      },
    ]);

    const failingCheckpointManager = {
      createCheckpoint: async () => {
        throw new Error("Disk full or permission denied");
      },
    } as unknown as CheckpointManager;

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      mode: "auto-edit",
    });

    const emittedEvents: RylowEvent[] = [];

    const outcome = await runAgent(
      {
        prompt: "Edit src/main.ts",
        projectRoot: tempDir,
        session,
        mode: "auto-edit",
        onEvent: (evt) => emittedEvents.push(evt),
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
        checkpointManager: failingCheckpointManager,
      },
    );

    expect(outcome.status).toBe("done");

    const warnEvt = outcome.events.find(
      (e) =>
        e.type === "error.raised" &&
        (e.data as { error?: { userMessage?: string } })?.error?.userMessage?.includes(
          "Checkpoint failed — /undo will not cover this change: Disk full or permission denied",
        ),
    );
    expect(warnEvt).toBeDefined();

    await session.close();
  });
});
