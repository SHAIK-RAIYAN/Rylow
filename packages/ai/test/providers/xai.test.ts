import { describe, expect, it } from "vitest";
import { createHttpModelClient } from "../../src/client.js";
import { buildOpenAIResponsesRequest } from "../../src/codecs/openai-responses.js";
import { xaiProvider } from "../../src/providers/xai.js";
import { ProviderRegistry } from "../../src/registry.js";
import type { NormalizedRequest, StreamEvent } from "../../src/types.js";

describe("xAI (Grok) Provider & Quirks (M3-T08 / PA-5)", () => {
  it("configures xaiProvider with openai-responses family and F3 quirks", () => {
    expect(xaiProvider.id).toBe("xai");
    expect(xaiProvider.family).toBe("openai-responses");
    expect(xaiProvider.baseUrl).toBe("https://api.x.ai/v1");
    expect(xaiProvider.authType).toBe("bearer");
    expect(xaiProvider.apiKeyEnv).toBe("XAI_API_KEY");
    expect(xaiProvider.defaultModel).toBe("grok-2-1212");
    expect(xaiProvider.quirks?.stripParams).toEqual([
      "presence_penalty",
      "frequency_penalty",
      "stop",
      "temperature",
    ]);
    expect(xaiProvider.quirks?.effortParam?.values?.max).toBe("xhigh");
  });

  it("is registered in ProviderRegistry", () => {
    const registry = new ProviderRegistry();
    const resolved = registry.get("xai");
    expect(resolved).toBeDefined();
    expect(resolved?.id).toBe("xai");
    expect(resolved?.family).toBe("openai-responses");
  });

  describe("Quirk F3: Parameter stripping & effort mapping (PA-5)", () => {
    it("ensures stripped parameters (temperature, penalties, stop) never appear in request body", () => {
      const req: NormalizedRequest = {
        model: {
          id: "grok-2-1212",
          name: "Grok 2",
          provider: "xai",
          family: "openai-responses",
          contextWindow: 128000,
          maxOutput: 8192,
          caps: {
            tools: true,
            parallelTools: true,
            reasoning: true,
            samplingParams: true,
          },
        },
        system: [{ text: "You are Grok." }],
        messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "Hello" }] }],
        tools: [],
        toolChoice: "auto",
        maxOutputTokens: 2048,
        temperature: 0.8,
        presencePenalty: 0.3,
        frequencyPenalty: 0.3,
        stop: ["###"],
        effort: "max",
        metadata: { sessionId: "s1", agentId: "main", role: "main" },
      };

      const payload = buildOpenAIResponsesRequest(req, xaiProvider.quirks);

      // PA-5 verification: stripped params must never appear
      expect(payload.temperature).toBeUndefined();
      expect(payload.presence_penalty).toBeUndefined();
      expect(payload.frequency_penalty).toBeUndefined();
      expect(payload.stop).toBeUndefined();

      // Reasoning encrypted content inclusion
      expect(payload.include).toEqual(["reasoning.encrypted_content"]);

      // Effort mapping: max -> xhigh
      expect(payload.reasoning?.effort).toBe("xhigh");
    });

    it("maps other effort levels correctly (low -> low, medium -> medium, high -> high)", () => {
      const reqWithHigh: NormalizedRequest = {
        model: {
          id: "grok-2-1212",
          name: "Grok 2",
          provider: "xai",
          family: "openai-responses",
          contextWindow: 128000,
          maxOutput: 8192,
          caps: { tools: true, parallelTools: true, reasoning: true },
        },
        system: [],
        messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "Hi" }] }],
        tools: [],
        toolChoice: "auto",
        maxOutputTokens: 1024,
        effort: "high",
        metadata: { sessionId: "s1", agentId: "main", role: "main" },
      };

      const payload = buildOpenAIResponsesRequest(reqWithHigh, xaiProvider.quirks);
      expect(payload.reasoning?.effort).toBe("high");
    });
  });

  describe("Streaming with createHttpModelClient", () => {
    it("routes requests to /responses with Bearer token and parses Responses stream", async () => {
      const requestedUrls: string[] = [];
      const requestedHeaders: Record<string, string>[] = [];

      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : (input as Request).url;
        requestedUrls.push(url);
        requestedHeaders.push((init?.headers as Record<string, string>) ?? {});

        const chunks = [
          'data: {"type":"response.output_text.delta","delta":"Hello from Grok!"}\n\n',
          'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":30,"output_tokens":6}}}\n\n',
          "data: [DONE]\n\n",
        ].join("");

        return new Response(chunks, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      };

      const client = createHttpModelClient({
        resolvedProvider: {
          def: xaiProvider,
          apiKey: "xai-test-key",
          headers: {},
        },
        fetchFn: mockFetch,
      });

      const req: NormalizedRequest = {
        model: {
          id: "grok-2-1212",
          name: "Grok 2",
          provider: "xai",
          family: "openai-responses",
          contextWindow: 128000,
          maxOutput: 8192,
          caps: { tools: true, parallelTools: true, reasoning: false },
        },
        system: [],
        messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "Hello" }] }],
        tools: [],
        toolChoice: "auto",
        maxOutputTokens: 1024,
        metadata: { sessionId: "s1", agentId: "main", role: "main" },
      };

      const events: StreamEvent[] = [];
      for await (const evt of client.stream(req)) {
        events.push(evt);
      }

      expect(requestedUrls[0]).toBe("https://api.x.ai/v1/responses");
      expect(requestedHeaders[0]?.Authorization).toBe("Bearer xai-test-key");
      expect(requestedHeaders[0]?.["User-Agent"]).toMatch(/^rylow\//);

      const textDeltas = events.filter(
        (e): e is Extract<StreamEvent, { type: "text.delta" }> => e.type === "text.delta",
      );
      expect(textDeltas).toHaveLength(1);
      expect(textDeltas[0]?.text).toBe("Hello from Grok!");
    });
  });
});
