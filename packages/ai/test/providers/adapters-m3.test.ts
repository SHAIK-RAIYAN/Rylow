import { describe, expect, it } from "vitest";
import { createHttpModelClient } from "../../src/client.js";
import { cerebrasProvider } from "../../src/providers/cerebras.js";
import { fireworksProvider } from "../../src/providers/fireworks.js";
import { groqProvider } from "../../src/providers/groq.js";
import { MISTRAL_BASE_URLS, mistralProvider } from "../../src/providers/mistral.js";
import { MOONSHOT_BASE_URLS, moonshotProvider } from "../../src/providers/moonshot.js";
import { QWEN_BASE_URLS, qwenProvider } from "../../src/providers/qwen.js";
import { togetherProvider } from "../../src/providers/together.js";
import { ZAI_BASE_URLS, zaiProvider } from "../../src/providers/zai.js";
import { ProviderRegistry } from "../../src/registry.js";
import type { NormalizedRequest, StreamEvent } from "../../src/types.js";

describe("Provider Adapters & Definitions (M3-T09)", () => {
  it("registers all 15 core providers in ProviderRegistry", () => {
    const registry = new ProviderRegistry();
    const expectedIds = [
      "ollama",
      "openai",
      "anthropic",
      "google",
      "deepseek",
      "xai",
      "mistral",
      "qwen",
      "moonshot",
      "zai",
      "groq",
      "together",
      "fireworks",
      "cerebras",
      "openrouter",
    ];

    for (const id of expectedIds) {
      expect(registry.has(id)).toBe(true);
      const def = registry.get(id);
      expect(def).toBeDefined();
      expect(def?.id).toBe(id);
    }
  });

  describe("Mistral AI", () => {
    it("configures mistral with default and codestral endpoints", () => {
      expect(mistralProvider.id).toBe("mistral");
      expect(mistralProvider.family).toBe("openai-chat");
      expect(mistralProvider.baseUrl).toBe(MISTRAL_BASE_URLS.default);
      expect(mistralProvider.apiKeyEnv).toBe("MISTRAL_API_KEY");
      expect(mistralProvider.defaultModel).toBe("mistral-large-latest");
      expect(MISTRAL_BASE_URLS.codestral).toBe("https://codestral.mistral.ai/v1");
    });
  });

  describe("Qwen (DashScope)", () => {
    it("configures qwen with international and china baseUrls", () => {
      expect(qwenProvider.id).toBe("qwen");
      expect(qwenProvider.family).toBe("openai-chat");
      expect(qwenProvider.baseUrl).toBe(QWEN_BASE_URLS.intl);
      expect(qwenProvider.apiKeyEnv).toBe("DASHSCOPE_API_KEY");
      expect(qwenProvider.defaultModel).toBe("qwen-plus");
      expect(QWEN_BASE_URLS.cn).toBe("https://dashscope.aliyuncs.com/compatible-mode/v1");
    });
  });

  describe("Moonshot / Kimi", () => {
    it("configures moonshot with honest User-Agent requirement and coding endpoints", () => {
      expect(moonshotProvider.id).toBe("moonshot");
      expect(moonshotProvider.family).toBe("openai-chat");
      expect(moonshotProvider.baseUrl).toBe(MOONSHOT_BASE_URLS.platform);
      expect(moonshotProvider.apiKeyEnv).toBe("MOONSHOT_API_KEY");
      expect(moonshotProvider.defaultModel).toBe("moonshot-v1-auto");
      expect(moonshotProvider.quirks?.requiresUserAgent).toBe(true);
      expect(MOONSHOT_BASE_URLS.codingOverseas).toBe("https://api.kimi.ai/coding/v1");
      expect(MOONSHOT_BASE_URLS.codingCn).toBe("https://api.kimi.com/coding/v1");
    });
  });

  describe("Z.ai (GLM)", () => {
    it("configures zai with supported PAYG endpoint", () => {
      expect(zaiProvider.id).toBe("zai");
      expect(zaiProvider.family).toBe("openai-chat");
      expect(zaiProvider.baseUrl).toBe(ZAI_BASE_URLS.paas);
      expect(zaiProvider.apiKeyEnv).toBe("ZAI_API_KEY");
      expect(zaiProvider.defaultModel).toBe("glm-4-plus");
    });
  });

  describe("Groq, Together, Fireworks, Cerebras", () => {
    it("configures groq with rate limit headers and versatile model", () => {
      expect(groqProvider.id).toBe("groq");
      expect(groqProvider.family).toBe("openai-chat");
      expect(groqProvider.baseUrl).toBe("https://api.groq.com/openai/v1");
      expect(groqProvider.apiKeyEnv).toBe("GROQ_API_KEY");
      expect(groqProvider.defaultModel).toBe("llama-3.3-70b-versatile");
      expect(groqProvider.quirks?.rateLimitHeaders).toBe(true);
    });

    it("configures together with meta-llama model", () => {
      expect(togetherProvider.id).toBe("together");
      expect(togetherProvider.family).toBe("openai-chat");
      expect(togetherProvider.baseUrl).toBe("https://api.together.xyz/v1");
      expect(togetherProvider.apiKeyEnv).toBe("TOGETHER_API_KEY");
      expect(togetherProvider.defaultModel).toBe("meta-llama/Llama-3.3-70B-Instruct-Turbo");
    });

    it("configures fireworks with fireworks model", () => {
      expect(fireworksProvider.id).toBe("fireworks");
      expect(fireworksProvider.family).toBe("openai-chat");
      expect(fireworksProvider.baseUrl).toBe("https://api.fireworks.ai/inference/v1");
      expect(fireworksProvider.apiKeyEnv).toBe("FIREWORKS_API_KEY");
      expect(fireworksProvider.defaultModel).toBe(
        "accounts/fireworks/models/llama-v3p3-70b-instruct",
      );
    });

    it("configures cerebras with cerebras model", () => {
      expect(cerebrasProvider.id).toBe("cerebras");
      expect(cerebrasProvider.family).toBe("openai-chat");
      expect(cerebrasProvider.baseUrl).toBe("https://api.cerebras.ai/v1");
      expect(cerebrasProvider.apiKeyEnv).toBe("CEREBRAS_API_KEY");
      expect(cerebrasProvider.defaultModel).toBe("llama3.3-70b");
    });
  });

  describe("Contract streaming execution across openai-chat providers", () => {
    it("streams tool calling round trip through mock provider endpoint", async () => {
      const requestedUrls: string[] = [];
      const requestedHeaders: Record<string, string>[] = [];

      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : (input as Request).url;
        requestedUrls.push(url);
        requestedHeaders.push((init?.headers as Record<string, string>) ?? {});

        const sseStream = [
          'data: {"choices":[{"delta":{"role":"assistant","tool_calls":[{"index":0,"id":"call_groq_1","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":\\"test.txt\\"}"}}]}}]}\n\n',
          'data: {"choices":[{"delta":{}}],"usage":{"prompt_tokens":25,"completion_tokens":15}}\n\n',
          "data: [DONE]\n\n",
        ].join("");

        return new Response(sseStream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      };

      const client = createHttpModelClient({
        resolvedProvider: {
          def: groqProvider,
          apiKey: "gsk_test_123",
          headers: {},
        },
        fetchFn: mockFetch,
      });

      const req: NormalizedRequest = {
        model: {
          id: "llama-3.3-70b-versatile",
          name: "Llama 3.3 70B",
          provider: "groq",
          family: "openai-chat",
          contextWindow: 128000,
          maxOutput: 8192,
          caps: { tools: true, parallelTools: true, reasoning: false },
        },
        system: [],
        messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "Read test.txt" }] }],
        tools: [
          {
            name: "read_file",
            description: "Read file",
            inputSchema: { type: "object", properties: { path: { type: "string" } } },
          },
        ],
        toolChoice: "auto",
        maxOutputTokens: 1024,
        metadata: { sessionId: "s1", agentId: "main", role: "main" },
      };

      const events: StreamEvent[] = [];
      for await (const evt of client.stream(req)) {
        events.push(evt);
      }

      expect(requestedUrls[0]).toBe("https://api.groq.com/openai/v1/chat/completions");
      expect(requestedHeaders[0]?.Authorization).toBe("Bearer gsk_test_123");
      expect(requestedHeaders[0]?.["User-Agent"]).toMatch(/^rylow\//);

      const tcStart = events.find(
        (e): e is Extract<StreamEvent, { type: "tool_call.start" }> => e.type === "tool_call.start",
      );
      expect(tcStart).toBeDefined();
      expect(tcStart?.name).toBe("read_file");
      expect(tcStart?.id).toBe("call_groq_1");

      const endEvent = events.find(
        (e): e is Extract<StreamEvent, { type: "end" }> => e.type === "end",
      );
      expect(endEvent?.stopReason).toBe("tool_use");
    });
  });
});
