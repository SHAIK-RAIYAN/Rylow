import { describe, expect, it } from "vitest";
import {
  AI_LAYER,
  cleanModelId,
  type ModelClient,
  type NormalizedRequest,
  type StreamEvent,
} from "../src/index.js";

describe("@rylow/ai module (M0-T09)", () => {
  it("exports AI_LAYER identifier", () => {
    expect(AI_LAYER).toBe("ai");
  });

  it("satisfies ModelClient contract type check", async () => {
    const dummyClient: ModelClient = {
      async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
        yield { type: "start", model: req.model.id };
        yield { type: "text.delta", text: "hello" };
        yield {
          type: "usage",
          usage: { inputTokens: 10, outputTokens: 5 },
        };
        yield {
          type: "end",
          stopReason: "end_turn",
          message: {
            id: "evt_test",
            role: "assistant",
            content: [{ type: "text", text: "hello" }],
          },
        };
      },
    };

    const req: NormalizedRequest = {
      model: {
        id: "test-model",
        name: "Test",
        provider: "test",
        family: "openai-chat",
        contextWindow: 128000,
        maxOutput: 4096,
        caps: { tools: true, parallelTools: true, reasoning: null },
      },
      system: [{ text: "sys" }],
      messages: [],
      tools: [],
      toolChoice: "auto",
      maxOutputTokens: 1000,
      metadata: { sessionId: "s1", agentId: "a1", role: "main" },
    };

    const events = [];
    for await (const evt of dummyClient.stream(req)) {
      events.push(evt);
    }
    expect(events.length).toBe(4);
    expect(events[0]?.type).toBe("start");
  });

  it("strips only the provider prefix in cleanModelId for slash-containing model ids (P00-T04)", () => {
    expect(cleanModelId("openrouter/anthropic/claude-sonnet-4.5", "openrouter")).toBe(
      "anthropic/claude-sonnet-4.5",
    );
    expect(cleanModelId("fireworks/accounts/fireworks/models/x", "fireworks")).toBe(
      "accounts/fireworks/models/x",
    );
    expect(cleanModelId("ollama/hf.co/u/m:Q4", "ollama")).toBe("hf.co/u/m:Q4");
    expect(cleanModelId("gpt-5")).toBe("gpt-5");
  });
});
