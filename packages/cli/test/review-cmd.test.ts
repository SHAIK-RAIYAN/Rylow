import { describe, expect, it } from "vitest";
import { executeSlashCommand } from "../src/interactive/commands.js";
import type { InteractiveState } from "../src/interactive/types.js";

describe("/review slash command (M5-T09)", () => {
  it("handles /review command cleanly and outputs review report", async () => {
    const state: InteractiveState = {
      workspaceRoot: process.cwd(),
      sessionId: "sess_review_1",
      session: null as unknown as InteractiveState["session"],
      model: "claude-3-5-sonnet",
      mode: "ask",
      isRunning: false,
      shouldQuit: false,
      committedLines: [],
      activeToolCards: new Map(),
      currentAssistantStreaming: "",
      composer: { text: "", cursor: 0 },
      approvalPrompt: null,
      status: {
        model: "claude-3-5-sonnet",
        mode: "ask",
        contextPercent: 0,
        contextTokens: "0",
        costUsd: "0.00",
        activeAgents: 1,
      },
      costUsd: 0,
      totalTokens: 0,
    };

    const result = await executeSlashCommand("/review --models claude-3-5-sonnet,gpt-4o", state);
    expect(result.handled).toBe(true);
    expect(result.message).toBeDefined();
    expect(result.message).toContain("Parallel Code Review (claude-3-5-sonnet, gpt-4o)");
  });
});
