import { describe, expect, it } from "vitest";
import { executeSlashCommand } from "../src/interactive/commands.js";
import type { InteractiveState } from "../src/interactive/types.js";

describe("/cost slash command (M3-T12)", () => {
  it("formats cost summary when no session events exist", async () => {
    const state: InteractiveState = {
      workspaceRoot: "/test",
      sessionId: "sess_123",
      session: null as unknown as InteractiveState["session"],
      model: "anthropic/claude-opus-5-5",
      mode: "ask",
      isRunning: false,
      shouldQuit: false,
      committedLines: [],
      activeToolCards: new Map(),
      currentAssistantStreaming: "",
      composer: { text: "", cursor: 0 },
      approvalPrompt: null,
      status: {
        model: "anthropic/claude-opus-5-5",
        mode: "ask",
        contextPercent: 0,
        contextTokens: "0",
        costUsd: "0.00",
        activeAgents: 1,
      },
      costUsd: 0,
      totalTokens: 0,
    };

    const result = await executeSlashCommand("/cost", state);
    expect(result.handled).toBe(true);
    expect(result.message).toContain("Rylow Session Usage & Cost Summary");
    expect(result.message).toContain("Totals:");
    expect(result.message).toContain("Turns:           0 / 80");
  });

  it("aggregates usage records from session events and calculates cache hit rate", async () => {
    const fakeEvents = [
      {
        v: 1,
        id: "ev_1",
        ts: "2026-11-20T10:00:00Z",
        session: "sess_123",
        agent: "main",
        type: "usage.recorded",
        data: {
          role: "main",
          model: "anthropic/claude-opus-5-5",
          inputTokens: 20000,
          outputTokens: 2000,
          cachedInputTokens: 30000,
          costUsd: 0.12,
          costSource: "catalog",
          latencyMs: 800,
          ttftMs: 250,
        },
      },
      {
        v: 1,
        id: "ev_2",
        ts: "2026-11-20T10:05:00Z",
        session: "sess_123",
        agent: "main",
        type: "usage.recorded",
        data: {
          role: "main",
          model: "anthropic/claude-opus-5-5",
          inputTokens: 10000,
          outputTokens: 1000,
          cachedInputTokens: 40000,
          costUsd: 0.08,
          costSource: "catalog",
          latencyMs: 700,
          ttftMs: 200,
        },
      },
    ];

    const fakeSession = {
      sessionId: "sess_123",
      getEvents: () => fakeEvents,
    };

    const state: InteractiveState = {
      workspaceRoot: "/test",
      sessionId: "sess_123",
      session: fakeSession as unknown as InteractiveState["session"],
      model: "anthropic/claude-opus-5-5",
      mode: "ask",
      isRunning: false,
      shouldQuit: false,
      committedLines: [],
      activeToolCards: new Map(),
      currentAssistantStreaming: "",
      composer: { text: "", cursor: 0 },
      approvalPrompt: null,
      status: {
        model: "anthropic/claude-opus-5-5",
        mode: "ask",
        contextPercent: 0,
        contextTokens: "0",
        costUsd: "0.20",
        activeAgents: 1,
      },
      costUsd: 0.2,
      totalTokens: 103000,
    };

    const result = await executeSlashCommand("/cost", state);
    expect(result.handled).toBe(true);
    expect(result.message).toContain("anthropic/claude-opus-5-5");
    expect(result.message).toContain("Turns:           2 / 80");
    expect(result.message).toContain("$0.2000 / $2.00");
    // Cache hit rate: (30000 + 40000) / (20000 + 10000 + 30000 + 40000) = 70000 / 100000 = 70%
    expect(result.message).toContain("Cache Hit Rate:  70%");
  });
});
