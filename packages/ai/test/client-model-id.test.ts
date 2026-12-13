import { describe, expect, it } from "vitest";
import { CredentialManager } from "../src/auth/credentials.js";
import type { KeyringAdapter } from "../src/auth/keyring.js";
import { cleanModelId, createAutoModelClient } from "../src/client.js";
import { ProviderRegistry } from "../src/registry.js";
import type { ModelInfo, NormalizedRequest } from "../src/types.js";

describe("cleanModelId keeps slashes inside provider-native ids (P00-T04)", () => {
  it("strips only the provider prefix", () => {
    expect(cleanModelId("openrouter/anthropic/claude-sonnet-4.5", "openrouter")).toBe(
      "anthropic/claude-sonnet-4.5",
    );
    expect(cleanModelId("fireworks/accounts/fireworks/models/x", "fireworks")).toBe(
      "accounts/fireworks/models/x",
    );
    expect(cleanModelId("ollama/hf.co/u/m:Q4", "ollama")).toBe("hf.co/u/m:Q4");
    expect(cleanModelId("gpt-5")).toBe("gpt-5");
  });

  it("falls back to stripping the first segment when the provider does not match", () => {
    expect(cleanModelId("gemini/gemini-2.5-flash", "google")).toBe("gemini-2.5-flash");
    expect(cleanModelId("openrouter/anthropic/claude-sonnet-4.5")).toBe(
      "anthropic/claude-sonnet-4.5",
    );
  });
});

describe("createAutoModelClient provider detection with slashed ids (P00-T04)", () => {
  const noKeyring: KeyringAdapter = {
    isAvailable: async () => false,
    getPassword: async () => null,
    setPassword: async () => {},
    deletePassword: async () => false,
  };

  function makeReq(id: string): NormalizedRequest {
    const model: ModelInfo = {
      id,
      name: id,
      provider: "unknown",
      family: "openai-chat",
      contextWindow: 8000,
      maxOutput: 256,
      caps: { tools: false, parallelTools: false, reasoning: false },
    };
    return {
      model,
      system: [],
      messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "hi" }] }],
      tools: [],
      toolChoice: "auto",
      maxOutputTokens: 16,
      metadata: { sessionId: "s1", agentId: "main", role: "main" },
    };
  }

  async function capture(modelRef: string, flagKey?: string) {
    const credentialManager = new CredentialManager({
      credentialsPath: "/nonexistent/rylow-test/credentials.json",
      keyring: noKeyring,
    });
    const registry = new ProviderRegistry({ credentialManager });
    if (flagKey) {
      // Inject a key without touching env or disk.
      const orig = registry.resolveProviderAsync.bind(registry);
      registry.resolveProviderAsync = (id: string) => orig(id, flagKey);
    }
    const calls: Array<{ url: string; body: { model?: string } }> = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : (input as Request).url;
      calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      if (url.endsWith("/api/chat")) {
        // Ollama streams NDJSON from its native /api/chat endpoint.
        const ndjson =
          '{"message":{"role":"assistant","content":"ok"},"done":false}\n{"done":true,"done_reason":"stop","prompt_eval_count":3,"eval_count":1}\n';
        return new Response(ndjson, { status: 200 });
      }
      const sse =
        'data: {"id":"c1","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
      return new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };
    const client = createAutoModelClient({ registry, fetchFn });
    for await (const _ev of client.stream(makeReq(modelRef))) {
      // drain
    }
    return calls;
  }

  it("sends the full nested id to OpenRouter", async () => {
    const calls = await capture("openrouter/anthropic/claude-sonnet-4.5", "sk-or-test");
    expect(calls[0]?.url).toContain("openrouter.ai");
    expect(calls[0]?.body.model).toBe("anthropic/claude-sonnet-4.5");
  });

  it("sends the full nested id to Fireworks", async () => {
    const calls = await capture("fireworks/accounts/fireworks/models/x", "fw-test");
    expect(calls[0]?.url).toContain("fireworks.ai");
    expect(calls[0]?.body.model).toBe("accounts/fireworks/models/x");
  });

  it("keeps namespaced Ollama tags intact", async () => {
    const calls = await capture("ollama/hf.co/u/m:Q4");
    expect(calls[0]?.url).toContain("localhost:11434");
    expect(calls[0]?.body.model).toBe("hf.co/u/m:Q4");
  });

  it("does not treat an unregistered first segment as a provider", async () => {
    const calls = await capture("hf.co/u/m:Q4");
    expect(calls[0]?.url).toContain("localhost:11434");
    expect(calls[0]?.body.model).toBe("hf.co/u/m:Q4");
  });
});
