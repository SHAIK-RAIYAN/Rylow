import type { AcpTurnContext } from "@rylow/integrations";
import { describe, expect, it, vi } from "vitest";
import { createAcpTurnRunner } from "../src/commands/acp-runner.js";

function fakeRuntime() {
  const dispose = vi.fn(async () => {});
  const runtime = {
    workspaceRoot: "/w",
    model: "m",
    mode: "ask",
    session: {},
    toolRegistry: {},
    modelClient: {},
    modelInfo: undefined,
    effort: undefined,
    systemPrompt: "sys",
    settings: { budget: { maxTurns: 5, maxCostUsd: null }, permissions: { allowYolo: false } },
    trusted: true,
    sandboxContext: undefined,
    checkpoints: undefined,
    orchestrator: undefined,
    contextDeps: () => ({}),
    setAgentSource: () => {},
    dispose,
  };
  return { runtime, dispose };
}

function ctxOf(over: Partial<AcpTurnContext> = {}) {
  const updates: Array<Record<string, unknown>> = [];
  const ctx: AcpTurnContext = {
    sessionId: "s1",
    cwd: "/w",
    mode: "ask",
    signal: new AbortController().signal,
    emitUpdate: (u) => updates.push(u as Record<string, unknown>),
    requestPermission: async () => ({ outcome: "approved", grantScope: "once" }),
    ...over,
  };
  return { ctx, updates };
}

describe("B7: ACP turn runner uses the real agent loop", () => {
  it("forwards events, asks the editor for approval, and reuses one runtime per session", async () => {
    const { runtime, dispose } = fakeRuntime();
    const createRuntime = vi.fn(async () => runtime);
    const decisions: string[] = [];
    const runAgent = vi.fn(async (input: Record<string, unknown>) => {
      const onEvent = input.onEvent as (e: unknown) => void;
      const approve = input.onApprovalRequest as (p: unknown) => Promise<{ decision: string }>;
      onEvent({ type: "assistant.delta", data: { textDelta: "hello" } });
      onEvent({
        type: "tool.started",
        data: { callId: "c1", name: "write_file", args: { path: "a" } },
      });
      decisions.push(
        (await approve({ callId: "c1", name: "write_file", args: {}, risk: "R2" })).decision,
      );
      onEvent({
        type: "tool.completed",
        data: { callId: "c1", name: "write_file", content: "ok", ok: true },
      });
      return { status: "done", exitCode: 0, turns: 1, events: [] };
    });
    const runner = createAcpTurnRunner({ createRuntime, runAgent } as never);
    const { ctx, updates } = ctxOf();

    const res = await runner.run("do it", ctx);
    expect(res.stopReason).toBe("end_turn");
    expect(updates.map((u) => u.updateType)).toEqual([
      "agent_message_delta",
      "tool_call_started",
      "tool_call_completed",
    ]);
    expect(decisions).toEqual(["approve_once"]);

    await runner.run("again", ctx);
    expect(createRuntime).toHaveBeenCalledTimes(1);
    expect(runAgent).toHaveBeenCalledTimes(2);
    expect(runAgent.mock.calls[0]?.[0]).toMatchObject({ prompt: "do it", signal: ctx.signal });

    await runner.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("denies when the editor rejects or does not answer, and maps cancel", async () => {
    const { runtime } = fakeRuntime();
    const answers: string[] = [];
    const runAgent = vi.fn(async (input: Record<string, unknown>) => {
      const approve = input.onApprovalRequest as (p: unknown) => Promise<{ decision: string }>;
      answers.push((await approve({ callId: "c", name: "shell", args: {}, risk: "R3" })).decision);
      return { status: "cancelled", exitCode: 130, turns: 1, events: [] };
    });
    const runner = createAcpTurnRunner({ createRuntime: async () => runtime, runAgent } as never);

    const rejecting = ctxOf({ requestPermission: async () => ({ outcome: "rejected" }) });
    expect((await runner.run("x", rejecting.ctx)).stopReason).toBe("cancelled");
    const failing = ctxOf({
      requestPermission: async () => {
        throw new Error("gone");
      },
    });
    await runner.run("x", failing.ctx);
    expect(answers).toEqual(["deny", "deny"]);
    await runner.dispose();
  });
});
