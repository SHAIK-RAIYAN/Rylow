import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { runAgent, SessionStore, ToolRegistry } from "@rylow/core";
import { type ContentBlock, defineToolContract } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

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
      text: "Default answer",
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

function validateToolPairInvariant(session: SessionStore): void {
  const events = session.getEvents();
  const proposed = new Set<string>();
  const terminated = new Set<string>();

  for (const e of events) {
    if (e.type === "tool.proposed") {
      const callId = (e.data as { callId: string }).callId;
      expect(proposed.has(callId)).toBe(false);
      proposed.add(callId);
    } else if (
      e.type === "tool.completed" ||
      e.type === "tool.failed" ||
      e.type === "tool.cancelled"
    ) {
      const callId = (e.data as { callId: string }).callId;
      expect(proposed.has(callId)).toBe(true);
      expect(terminated.has(callId)).toBe(false);
      terminated.add(callId);
    }
  }

  expect(terminated.size).toBe(proposed.size);
  for (const id of proposed) {
    expect(terminated.has(id)).toBe(true);
  }
}

describe("End-to-End Agent Loop & Session Integrity (Phase 04 Exit Gate)", () => {
  let tempDir: string;
  let registry: ToolRegistry;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-e2e-loop-"));
    registry = new ToolRegistry();

    registry.register({
      contract: defineToolContract({
        name: "read_file",
        description: "Read file",
        inputSchema: z.object({ path: z.string() }),
        outputSchema: z.object({ content: z.string() }),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: async (input) => ({ ok: true, data: { content: `content of ${input.path}` } }),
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
  });

  afterEach(async () => {
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("Step 1: plan-mode edit attempt -> model adapts -> done", async () => {
    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      mode: "plan",
    });

    const client = new ScriptedMockModelClient([
      {
        toolCalls: [
          { id: "c_edit", name: "edit_file", args: { path: "src/auth.ts", content: "code" } },
        ],
      },
      {
        text: "I see editing is not allowed in plan mode. Here is the refactoring plan instead.",
      },
    ]);

    const outcome = await runAgent(
      {
        prompt: "Refactor auth",
        projectRoot: tempDir,
        session,
        mode: "plan",
      },
      {
        modelClient: client,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    expect(outcome.exitCode).toBe(0);
    expect(outcome.finalAnswer).toContain("Here is the refactoring plan instead");

    const failedEvt = session.getEvents().find((e) => e.type === "tool.failed");
    expect(failedEvt).toBeDefined();
    const failedData = failedEvt?.data as { error?: string } | undefined;
    expect(failedData?.error).toContain("POLICY_DENIED");

    validateToolPairInvariant(session);
    await session.close();
  });

  it("Step 2: parallel reads execute and maintain tool-pair invariant", async () => {
    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      mode: "auto",
    });

    const client = new ScriptedMockModelClient([
      {
        toolCalls: [
          { id: "c_read_1", name: "read_file", args: { path: "src/a.ts" } },
          { id: "c_read_2", name: "read_file", args: { path: "src/b.ts" } },
          { id: "c_read_3", name: "read_file", args: { path: "src/c.ts" } },
        ],
      },
      {
        text: "Read all 3 files in parallel successfully.",
      },
    ]);

    const outcome = await runAgent(
      {
        prompt: "Read files a, b, c",
        projectRoot: tempDir,
        session,
        mode: "auto",
      },
      {
        modelClient: client,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    expect(outcome.exitCode).toBe(0);

    const completedCalls = session
      .getEvents()
      .filter((e) => e.type === "tool.completed")
      .map((e) => (e.data as { callId: string }).callId);
    expect(completedCalls).toContain("c_read_1");
    expect(completedCalls).toContain("c_read_2");
    expect(completedCalls).toContain("c_read_3");

    validateToolPairInvariant(session);
    await session.close();
  });

  it("Step 3: approve-session reuse auto-approves subsequent identical tool call", async () => {
    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      mode: "ask",
    });

    const sessionRules: Array<{ effect: "allow"; tool: string; scope: "session" }> = [];
    let promptCount = 0;

    const onApprovalRequest = async (promptData: {
      name: string;
      args: Record<string, unknown>;
    }) => {
      promptCount += 1;
      sessionRules.push({ effect: "allow", tool: promptData.name, scope: "session" });
      return { decision: "approve_session" as const };
    };

    const client = new ScriptedMockModelClient([
      {
        toolCalls: [
          { id: "c_edit_1", name: "edit_file", args: { path: "src/a.ts", content: "first" } },
        ],
      },
      {
        toolCalls: [
          { id: "c_edit_2", name: "edit_file", args: { path: "src/a.ts", content: "second" } },
        ],
      },
      {
        text: "Both edits completed.",
      },
    ]);

    const outcome = await runAgent(
      {
        prompt: "Edit src/a.ts twice",
        projectRoot: tempDir,
        session,
        mode: "ask",
        getRules: () => sessionRules,
        onApprovalRequest,
      },
      {
        modelClient: client,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    expect(outcome.exitCode).toBe(0);
    expect(promptCount).toBe(1); // Asked only once due to approve_session!

    validateToolPairInvariant(session);
    await session.close();
  });

  it("Step 4: abort mid-tool preserves tool-pair invariant and cancels pending tool calls", async () => {
    const controller = new AbortController();

    registry.register({
      contract: defineToolContract({
        name: "hanging_tool",
        description: "Hangs until aborted",
        inputSchema: z.object({}),
        outputSchema: z.object({}),
        risk: "R1",
        concurrencySafe: false,
      }),
      execute: async (_input, ctx) => {
        // Trigger abort mid-execution
        controller.abort();
        if (ctx.signal.aborted) {
          throw new Error("Tool execution cancelled");
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
        return { ok: true, data: {} };
      },
    });

    const session = await SessionStore.create({
      baseDir: tempDir,
      projectRoot: tempDir,
      mode: "auto-edit",
    });

    const client = new ScriptedMockModelClient([
      {
        toolCalls: [
          { id: "c_hang_1", name: "hanging_tool", args: {} },
          { id: "c_hang_2", name: "hanging_tool", args: {} },
        ],
      },
    ]);

    const outcome = await runAgent(
      {
        prompt: "Run hanging tool",
        projectRoot: tempDir,
        session,
        mode: "auto-edit",
        signal: controller.signal,
      },
      {
        modelClient: client,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("cancelled");
    expect(outcome.exitCode).toBe(130);

    validateToolPairInvariant(session);
    await session.close();
  });
});
