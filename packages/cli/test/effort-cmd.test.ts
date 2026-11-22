import { describe, expect, it } from "vitest";
import { executeSlashCommand } from "../src/interactive/commands.js";
import type { InteractiveState } from "../src/interactive/types.js";

describe("/effort slash command (M3-T13)", () => {
  it("/effort displays reasoning effort configuration and hidden levels", async () => {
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

    const res = await executeSlashCommand("/effort", state);
    expect(res.handled).toBe(true);
    expect(res.message).toContain("Reasoning Effort for anthropic/claude-opus-5-5");
    expect(res.message).toContain("output_config.effort");
    expect(res.message).toContain("Allowed levels: low, medium, high, max (extras: xhigh)");
  });

  it("/effort updates level and warns for Anthropic prompt cache", async () => {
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

    const res = await executeSlashCommand("/effort high", state);
    expect(res.handled).toBe(true);
    expect(res.message).toContain("Reasoning effort updated to: high (native: high)");
    expect(res.message).toContain("reduce prompt cache hits");
    expect(state.status.effort).toBe("high");
  });

  it("/effort rejects unsupported levels", async () => {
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

    const res = await executeSlashCommand("/effort minimal", state);
    expect(res.handled).toBe(true);
    expect(res.message).toContain("is not supported");
  });

  it("/effort displays error on models without reasoning support", async () => {
    const state: InteractiveState = {
      workspaceRoot: "/test",
      sessionId: "sess_123",
      session: null as unknown as InteractiveState["session"],
      model: "google/gemini-3.8-flash",
      mode: "ask",
      isRunning: false,
      shouldQuit: false,
      committedLines: [],
      activeToolCards: new Map(),
      currentAssistantStreaming: "",
      composer: { text: "", cursor: 0 },
      approvalPrompt: null,
      status: {
        model: "google/gemini-3.8-flash",
        mode: "ask",
        contextPercent: 0,
        contextTokens: "0",
        costUsd: "0.00",
        activeAgents: 1,
      },
      costUsd: 0,
      totalTokens: 0,
    };

    const res = await executeSlashCommand("/effort", state);
    expect(res.handled).toBe(true);
    expect(res.message).toContain(
      "Reasoning effort is not supported by model 'google/gemini-3.8-flash'",
    );
  });
});
