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
    expect(result.message).toBe("Nothing spent yet in this chat.");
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
    expect(result.message).toContain("This chat: $0.20 · 103,000 tokens · 2 requests");
    // Share of the input that was already cached: 70000 / (30000 + 70000) = 70%
    expect(result.message).toContain("70% of what was sent had been seen before");
    // A few plain lines, none of the old table or jargon.
    expect((result.message ?? "").split("\n").length).toBeLessThanOrEqual(8);
    expect(result.message).not.toContain("Cache Hit Rate");
    expect(result.message).not.toContain("=====");
  });
});
