import { describe, expect, it } from "vitest";
import { getEventJsonSchema, rylowEventSchema } from "../src/events.js";
import { generateEventId, generateSessionId } from "../src/ids.js";

describe("Events module", () => {
  const baseEnvelope = () => ({
    v: 1 as const,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session: generateSessionId(),
    agent: "main" as const,
  });

  const eventTestCases = [
    {
      type: "session.started",
      validData: {
        projectId: "proj1",
        cwd: "/home/user/proj",
        model: "openai/gpt-4o",
        mode: "auto-edit",
      },
      invalidData: { projectId: 123 },
    },
    {
      type: "session.resumed",
      validData: { projectId: "proj1", resumedFromEventId: generateEventId() },
      invalidData: { projectId: "proj1", resumedFromEventId: "not-an-event-id" },
    },
    {
      type: "session.ended",
      validData: { reason: "done" },
      invalidData: { reason: "invalid-reason" },
    },
    {
      type: "turn.started",
      validData: { turnId: "turn_1", userMessage: "Hello" },
      invalidData: { turnId: 123 },
    },
    {
      type: "turn.completed",
      validData: { turnId: "turn_1", status: "success" },
      invalidData: { turnId: "turn_1", status: "invalid-status" },
    },
    {
      type: "user.message",
      validData: { text: "Fix the bug" },
      invalidData: { text: 123 },
    },
    {
      type: "assistant.delta",
      validData: { textDelta: "Thinking..." },
      invalidData: { textDelta: 123 },
    },
    {
      type: "assistant.message",
      validData: { content: [{ type: "text", text: "I fixed it" }] },
      invalidData: { content: [{ type: "wrong", text: "hi" }] },
    },
    {
      type: "reasoning.delta",
      validData: { reasoningDelta: "step 1" },
      invalidData: { reasoningDelta: null },
    },
    {
      type: "reasoning.message",
      validData: { text: "Done reasoning", provider: "deepseek" },
      invalidData: { text: 123 },
    },
    {
      type: "tool.proposed",
      validData: { callId: "call_1", name: "read_file", args: { path: "a.ts" }, risk: "R0" },
      invalidData: { callId: "call_1", name: "read_file", args: {}, risk: "R9" },
    },
    {
      type: "tool.approval.requested",
      validData: {
        callId: "call_1",
        name: "shell",
        args: { command: "rm" },
        risk: "R3",
        promptOptions: ["y", "n"],
      },
      invalidData: { callId: "call_1", name: "shell", risk: "R3" },
    },
    {
      type: "tool.approval.resolved",
      validData: { callId: "call_1", decision: "approve_once" },
      invalidData: { callId: "call_1", decision: "unknown" },
    },
    {
      type: "tool.started",
      validData: { callId: "call_1", name: "read_file", args: {} },
      invalidData: { callId: "call_1" },
    },
    {
      type: "tool.output.delta",
      validData: { callId: "call_1", outputDelta: "line 1", stream: "stdout" },
      invalidData: { callId: "call_1", stream: "other" },
    },
    {
      type: "tool.completed",
      validData: { callId: "call_1", name: "read_file", content: "data", ok: true },
      invalidData: { callId: "call_1", name: "read_file", ok: "not-bool" },
    },
    {
      type: "tool.failed",
      validData: { callId: "call_1", name: "read_file", error: "File not found" },
      invalidData: { callId: "call_1" },
    },
    {
      type: "tool.cancelled",
      validData: { callId: "call_1", name: "read_file" },
      invalidData: { callId: 123 },
    },
    {
      type: "plan.updated",
      validData: { plan: "Step 1\nStep 2", version: 1 },
      invalidData: { plan: 123 },
    },
    {
      type: "task.updated",
      validData: { taskId: "t1", title: "Write tests", status: "in_progress" },
      invalidData: { taskId: "t1", status: "not-status" },
    },
    {
      type: "context.manifest",
      validData: {
        effectiveTokens: 5000,
        maxBudget: 200000,
        slices: [{ name: "system", tokens: 500, cacheable: true }],
      },
      invalidData: { effectiveTokens: "5000" },
    },
    {
      type: "context.compacted",
      validData: { tier: "T1", beforeTokens: 160000, afterTokens: 40000 },
      invalidData: { tier: "T9" },
    },
    {
      type: "context.recalled",
      validData: { query: "api auth", resultsCount: 2, eventIds: [generateEventId()] },
      invalidData: { query: "api auth", eventIds: ["bad-id"] },
    },
    {
      type: "checkpoint.created",
      validData: { checkpointId: "cp_1", gitCommitSha: "abc1234" },
      invalidData: { checkpointId: 123 },
    },
    {
      type: "checkpoint.restored",
      validData: { checkpointId: "cp_1", gitCommitSha: "abc1234" },
      invalidData: { checkpointId: 123 },
    },
    {
      type: "agent.spawned",
      validData: { agentId: "agt_1", role: "explore", task: "find auth files", mode: "read" },
      invalidData: { agentId: "agt_1", mode: "destroy" },
    },
    {
      type: "agent.progress",
      validData: { agentId: "agt_1", message: "reading files", percent: 50 },
      invalidData: { agentId: 123 },
    },
    {
      type: "agent.completed",
      validData: { agentId: "agt_1", status: "success", summary: "found 3 files" },
      invalidData: { agentId: "agt_1", status: "other" },
    },
    {
      type: "agent.failed",
      validData: { agentId: "agt_1", error: "crashed" },
      invalidData: { agentId: 123 },
    },
    {
      type: "agent.cancelled",
      validData: { agentId: "agt_1" },
      invalidData: { agentId: 123 },
    },
    {
      type: "model.switched",
      validData: { previousModel: "openai/gpt-4o", newModel: "anthropic/claude-3-7-sonnet" },
      invalidData: { previousModel: 123 },
    },
    {
      type: "provider.fallback",
      validData: { fromProvider: "openai", toProvider: "openrouter", reason: "429 rate limit" },
      invalidData: { fromProvider: 123 },
    },
    {
      type: "usage.recorded",
      validData: { inputTokens: 1000, outputTokens: 50, costUsd: 0.005 },
      invalidData: { inputTokens: "1000" },
    },
    {
      type: "budget.warning",
      validData: { metric: "cost", used: 8, limit: 10, percent: 80 },
      invalidData: { metric: "wrong" },
    },
    {
      type: "budget.exceeded",
      validData: { metric: "tokens", used: 200001, limit: 200000 },
      invalidData: { metric: "wrong" },
    },
    {
      type: "error.raised",
      validData: {
        error: {
          code: "PROVIDER_RETRYABLE",
          class: "provider",
          retryable: true,
          userMessage: "Rate limit",
          audience: "both",
        },
      },
      invalidData: { error: { code: "" } },
    },
    {
      type: "memory.proposed",
      validData: { scope: "project", kind: "decision", text: "Use TypeScript" },
      invalidData: { scope: "global" },
    },
    {
      type: "memory.accepted",
      validData: { memoryId: "mem_1", scope: "session", text: "Session note" },
      invalidData: { memoryId: 123 },
    },
    {
      type: "hook.started",
      validData: { hook: "PreToolUse", command: "check.sh" },
      invalidData: { hook: 123 },
    },
    {
      type: "hook.completed",
      validData: { hook: "PreToolUse", exitCode: 0, durationMs: 25 },
      invalidData: { exitCode: "zero" },
    },
    {
      type: "run.result",
      validData: { status: "success", exitCode: 0, summary: "Completed task" },
      invalidData: { status: "unknown", exitCode: "0" },
    },
  ];

  for (const tc of eventTestCases) {
    it(`validates ${tc.type} valid and invalid examples`, () => {
      const validEvent = {
        ...baseEnvelope(),
        type: tc.type,
        data: tc.validData,
      };
      expect(rylowEventSchema.parse(validEvent)).toEqual(validEvent);

      const invalidEvent = {
        ...baseEnvelope(),
        type: tc.type,
        data: tc.invalidData,
      };
      expect(() => rylowEventSchema.parse(invalidEvent)).toThrow();
    });
  }

  it("exports a valid JSON schema for NDJSON consumers", () => {
    const jsonSchema = getEventJsonSchema();
    expect(jsonSchema).toBeDefined();
    expect(typeof jsonSchema).toBe("object");
  });
});
