import type { Message } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { createHttpModelClient } from "../../src/client.js";
import {
  buildOpenAIChatRequest,
  encodeHistory,
  mapOpenAIEffort,
} from "../../src/codecs/openai-chat.js";
import { deepseekProvider } from "../../src/providers/deepseek.js";
import { ProviderRegistry } from "../../src/registry.js";
import type { NormalizedRequest, StreamEvent } from "../../src/types.js";

describe("DeepSeek Provider & Quirks F1/F2 (M3-T07 / PA-4)", () => {
  it("configures deepseekProvider with bearer auth, reasoning replay, and stripped sampling params", () => {
    expect(deepseekProvider.id).toBe("deepseek");
    expect(deepseekProvider.family).toBe("openai-chat");
    expect(deepseekProvider.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(deepseekProvider.authType).toBe("bearer");
    expect(deepseekProvider.apiKeyEnv).toBe("DEEPSEEK_API_KEY");
    expect(deepseekProvider.defaultModel).toBe("deepseek-reasoner");
    expect(deepseekProvider.quirks?.replayReasoningField).toBe(true);
    expect(deepseekProvider.quirks?.reasoningField).toBe("reasoning_content");
    expect(deepseekProvider.quirks?.stripParams).toEqual([
      "temperature",
      "presence_penalty",
      "frequency_penalty",
    ]);
  });

  it("is registered in ProviderRegistry", () => {
    const registry = new ProviderRegistry();
    const resolved = registry.get("deepseek");
    expect(resolved).toBeDefined();
    expect(resolved?.id).toBe("deepseek");
    expect(resolved?.family).toBe("openai-chat");
  });

  describe("Quirk F1: reasoning_content replay (PA-4)", () => {
    it("replays reasoning_content when tools are present in request or history", () => {
      const messagesWithTools: Message[] = [
        {
          id: "m1",
          role: "user",
          content: [{ type: "text", text: "Read file index.ts" }],
        },
        {
          id: "m2",
          role: "assistant",
          content: [
            {
              type: "reasoning",
              text: "I need to inspect index.ts to find the exports.",
              model: "deepseek-reasoner",
            },
            {
              type: "tool_call",
              id: "call_read_1",
              name: "read_file",
              args: { path: "index.ts" },
            },
          ],
        },
        {
          id: "m3",
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolCallId: "call_read_1",
              name: "read_file",
              ok: true,
              content: "export const A = 1;",
            },
          ],
        },
      ];

      const wire = encodeHistory(
        messagesWithTools,
        deepseekProvider.quirks,
        "deepseek-reasoner",
        true, // tools present
      );

      const assistantWire = wire.find((w) => w.role === "assistant");
      expect(assistantWire).toBeDefined();
      expect(assistantWire?.reasoning_content).toBe(
        "I need to inspect index.ts to find the exports.",
      );
    });

    it("omits reasoning_content when no tools are present (pure chat case)", () => {
      const messagesWithoutTools: Message[] = [
        {
          id: "m1",
          role: "user",
          content: [{ type: "text", text: "Explain monads" }],
        },
        {
          id: "m2",
          role: "assistant",
          content: [
            {
              type: "reasoning",
              text: "A monad is a design pattern in functional programming.",
              model: "deepseek-reasoner",
            },
            {
              type: "text",
              text: "Monads represent computations as a sequence of steps.",
            },
          ],
        },
      ];

      const wire = encodeHistory(
        messagesWithoutTools,
        deepseekProvider.quirks,
        "deepseek-reasoner",
        false, // tools NOT present
      );

      const assistantWire = wire.find((w) => w.role === "assistant");
      expect(assistantWire).toBeDefined();
      expect(assistantWire?.reasoning_content).toBeUndefined();
    });

    it("drops reasoning_content from different models during model switch (Invariant 2)", () => {
      const messagesFromClaude: Message[] = [
        {
          id: "m1",
          role: "user",
          content: [{ type: "text", text: "Look at the repo" }],
        },
        {
          id: "m2",
          role: "assistant",
          content: [
            {
              type: "reasoning",
              text: "Claude thinking text",
              model: "claude-3-5-sonnet", // Different model!
            },
            {
              type: "tool_call",
              id: "call_c1",
              name: "list_dir",
              args: { path: "." },
            },
          ],
        },
        {
          id: "m3",
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolCallId: "call_c1",
              name: "list_dir",
              ok: true,
              content: "file1.ts",
            },
          ],
        },
      ];

      const wire = encodeHistory(
        messagesFromClaude,
        deepseekProvider.quirks,
        "deepseek-reasoner",
        true,
      );

      const assistantWire = wire.find((w) => w.role === "assistant");
      expect(assistantWire).toBeDefined();
      // Must NOT replay Claude's reasoning to DeepSeek
      expect(assistantWire?.reasoning_content).toBeUndefined();
    });
  });

  describe("Quirk F2: Ignored sampling parameters & effort mapping", () => {
    it("strips temperature, presence_penalty, and frequency_penalty from request payload", () => {
      const req: NormalizedRequest = {
        model: {
          id: "deepseek-reasoner",
          name: "DeepSeek Reasoner",
          provider: "deepseek",
          family: "openai-chat",
          contextWindow: 128000,
          maxOutput: 8192,
          caps: {
            tools: true,
            parallelTools: true,
            reasoning: true,
            samplingParams: true, // even if model caps say true, provider stripParams overrides
          },
        },
        system: [],
        messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "Hi" }] }],
        tools: [],
        toolChoice: "auto",
        maxOutputTokens: 2048,
        temperature: 0.7,
        presencePenalty: 0.5,
        frequencyPenalty: 0.5,
        metadata: { sessionId: "s1", agentId: "main", role: "main" },
      };

      const payload = buildOpenAIChatRequest(req, deepseekProvider.quirks);

      expect(payload.temperature).toBeUndefined();
      expect(payload.presence_penalty).toBeUndefined();
      expect(payload.frequency_penalty).toBeUndefined();
    });

    it("maps effort levels to reasoning_effort per DeepSeek documentation", () => {
      expect(mapOpenAIEffort("minimal", deepseekProvider.quirks)).toBe("low");
      expect(mapOpenAIEffort("low", deepseekProvider.quirks)).toBe("low");
      expect(mapOpenAIEffort("medium", deepseekProvider.quirks)).toBe("high");
      expect(mapOpenAIEffort("high", deepseekProvider.quirks)).toBe("high");
      expect(mapOpenAIEffort("max", deepseekProvider.quirks)).toBe("max");
    });
  });

  describe("Streaming execution with reasoning_content", () => {
    it("streams and yields reasoning.delta from reasoning_content SSE chunks", async () => {
      const requestedHeaders: Record<string, string>[] = [];

      const mockFetch: typeof fetch = async (_input, init) => {
        requestedHeaders.push((init?.headers as Record<string, string>) ?? {});

        const chunks = [
          'data: {"choices":[{"delta":{"role":"assistant","reasoning_content":"Let me calculate 2+2"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":" 4"}}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
          "data: [DONE]\n\n",
        ].join("");

        return new Response(chunks, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      };

      const client = createHttpModelClient({
        resolvedProvider: {
          def: deepseekProvider,
          apiKey: "sk-deepseek-test",
          headers: {},
        },
        fetchFn: mockFetch,
      });

      const req: NormalizedRequest = {
        model: {
          id: "deepseek-reasoner",
          name: "DeepSeek Reasoner",
          provider: "deepseek",
          family: "openai-chat",
          contextWindow: 128000,
          maxOutput: 8192,
          caps: {
            tools: true,
            parallelTools: true,
            reasoning: true,
          },
        },
        system: [],
        messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "2+2?" }] }],
        tools: [],
        toolChoice: "auto",
        maxOutputTokens: 1024,
        metadata: { sessionId: "s1", agentId: "main", role: "main" },
      };

      const events: StreamEvent[] = [];
      for await (const evt of client.stream(req)) {
        events.push(evt);
      }

      expect(requestedHeaders[0]?.Authorization).toBe("Bearer sk-deepseek-test");

      const reasoningDeltas = events.filter(
        (e): e is Extract<StreamEvent, { type: "reasoning.delta" }> => e.type === "reasoning.delta",
      );
      expect(reasoningDeltas).toHaveLength(1);
      expect(reasoningDeltas[0]?.text).toBe("Let me calculate 2+2");

      const textDeltas = events.filter(
        (e): e is Extract<StreamEvent, { type: "text.delta" }> => e.type === "text.delta",
      );
      expect(textDeltas).toHaveLength(1);
      expect(textDeltas[0]?.text).toBe(" 4");

      const endEvent = events.find(
        (e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end",
      );
      expect(endEvent).toBeDefined();
      expect(endEvent?.message.content[0]?.type).toBe("reasoning");
      expect((endEvent?.message.content[0] as { text: string })?.text).toBe("Let me calculate 2+2");
    });
  });
});
