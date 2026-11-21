import { describe, expect, it } from "vitest";
import { createCustomProvider } from "../src/providers/custom.js";
import { defaultRegistry, ProviderRegistry } from "../src/registry.js";

describe("ProviderRegistry (M1-T03)", () => {
  it("initializes with built-in default providers", () => {
    const list = defaultRegistry.list();
    expect(list.some((p) => p.id === "ollama")).toBe(true);
    expect(list.some((p) => p.id === "openai")).toBe(true);
    expect(list.some((p) => p.id === "openrouter")).toBe(true);

    const ollama = defaultRegistry.get("ollama");
    expect(ollama?.baseUrl).toBe("http://localhost:11434/v1");
    expect(ollama?.authType).toBe("none");
  });

  it("registers and retrieves custom providers", () => {
    const registry = new ProviderRegistry();
    const custom = createCustomProvider({
      id: "local-vllm",
      name: "vLLM Inference Server",
      baseUrl: "http://localhost:8000/v1",
      defaultModel: "mistral-7b-instruct",
    });

    registry.register(custom);
    expect(registry.has("local-vllm")).toBe(true);
    expect(registry.get("local-vllm")?.baseUrl).toBe("http://localhost:8000/v1");
  });

  it("resolves API keys from explicit input or environment variables", () => {
    const registry = new ProviderRegistry();

    // Explicit key
    const explicitKey = registry.resolveApiKey("openai", "sk-test-explicit");
    expect(explicitKey).toBe("sk-test-explicit");

    // Environment variable resolution
    process.env.OPENAI_API_KEY = "sk-env-test-key";
    const envKey = registry.resolveApiKey("openai");
    expect(envKey).toBe("sk-env-test-key");
    delete process.env.OPENAI_API_KEY;

    // Provider with authType="none" has no apiKeyEnv
    const ollamaKey = registry.resolveApiKey("ollama");
    expect(ollamaKey).toBeUndefined();
  });

  it("builds resolved provider headers including Bearer token and User-Agent", () => {
    const registry = new ProviderRegistry();
    const resolved = registry.resolveProvider("openai", "sk-secret-token");

    expect(resolved).not.toBeUndefined();
    expect(resolved?.headers.Authorization).toBe("Bearer sk-secret-token");
    expect(resolved?.headers["Content-Type"]).toBe("application/json");
    expect(resolved?.headers["User-Agent"]).toContain("rylow/");
  });
});
