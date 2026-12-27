import { describe, expect, it } from "vitest";
import { ModelCatalog } from "../src/catalog/index.js";
import { freeKindOf, isFreeRef, providerOffersFreeTier } from "../src/free.js";
import type { LocalServer } from "../src/local-detect.js";
import { ProviderRegistry } from "../src/registry.js";
import { chooseStartupModel } from "../src/startup-choice.js";

const registry = new ProviderRegistry();
const catalog = new ModelCatalog({ registry, loadCache: false });

const ollama = (
  models: Array<Partial<LocalServer["models"][number]> & { id: string }>,
): LocalServer => ({
  providerId: "ollama",
  name: "Ollama",
  baseUrl: "http://localhost:11434/v1",
  models: models.map((m) => ({ ref: `ollama/${m.id}`, embedding: false, ...m })),
});

const pick = (over: Partial<Parameters<typeof chooseStartupModel>[0]>) =>
  chooseStartupModel({
    readyProviders: [],
    localServers: [],
    registry,
    catalog,
    ...over,
  });

describe("startup model choice (UX2-P02)", () => {
  it("regression: openai key + free Gemini key no longer picks paid OpenAI by registry order", () => {
    const c = pick({ readyProviders: ["openai", "google"] });
    expect(c?.ref.startsWith("google/")).toBe(true);
    expect(c?.reason).toBe("free-key");
    expect(c?.alsoReady).toEqual(["openai"]);
  });

  it("prefers a running tool-capable local model over any key", () => {
    const c = pick({
      readyProviders: ["anthropic", "google"],
      localServers: [ollama([{ id: "qwen3-coder:30b", tools: true }])],
    });
    expect(c).toMatchObject({ ref: "ollama/qwen3-coder:30b", reason: "local" });
  });

  it("never picks an embedding model or a model reported without tools", () => {
    const c = pick({
      localServers: [
        ollama([
          { id: "nomic-embed-text", embedding: true, tools: true },
          { id: "llama3.2:1b", tools: false },
        ]),
      ],
    });
    expect(c).toBeUndefined();
  });

  it("keeps the last used model when it still runs", () => {
    expect(
      pick({ lastUsed: "anthropic/claude-sonnet-5-5", readyProviders: ["anthropic", "google"] })
        ?.reason,
    ).toBe("last-used");
    // A local last-used model is trusted even before the server answers.
    expect(pick({ lastUsed: "ollama/x:1b" })?.ref).toBe("ollama/x:1b");
  });

  it("drops the last used model when its key is gone and falls back to what is ready", () => {
    const c = pick({ lastUsed: "openai/gpt-6.2-sol", readyProviders: ["google"] });
    expect(c?.ref.startsWith("google/")).toBe(true);
  });

  it("keeps a saved cloud model when nothing else is ready (its first request says how to connect)", () => {
    expect(pick({ lastUsed: "openai/gpt-6.2-sol" })?.ref).toBe("openai/gpt-6.2-sol");
  });

  it("is deterministic: several paid keys follow the fixed order, not registry order", () => {
    const c = pick({ readyProviders: ["openai", "anthropic", "deepseek"] });
    expect(c?.ref.startsWith("anthropic/")).toBe(true);
    expect(c?.reason).toBe("key");
  });

  it("returns nothing when nothing is ready", () => {
    expect(pick({})).toBeUndefined();
  });
});

describe("free model detection (UX2-P03)", () => {
  const lookup = { registry, catalog };
  it("local providers are local, including LM Studio, llama.cpp, vLLM and Jan", () => {
    for (const ref of ["ollama/a", "lmstudio/a", "llamacpp/a", "vllm/a", "jan/a"]) {
      expect(freeKindOf(ref, lookup)).toBe("local");
    }
  });
  it("OpenRouter :free ids are free; paid ids are not", () => {
    expect(freeKindOf("openrouter/qwen/qwen3-coder:free", lookup)).toBe("free");
    expect(freeKindOf("openrouter/anthropic/claude-sonnet-5.5", lookup)).toBeUndefined();
  });
  it("regression: an id that merely contains the letters 'free' is not free", () => {
    expect(isFreeRef("openrouter/vendor/carefree-pro", lookup)).toBe(false);
  });
  it("Gemini and Groq are free tier", () => {
    expect(providerOffersFreeTier(registry.get("google"), catalog)).toBe(true);
    expect(providerOffersFreeTier(registry.get("groq"), catalog)).toBe(true);
    expect(providerOffersFreeTier(registry.get("openai"), catalog)).toBe(false);
    expect(freeKindOf("groq/openai/gpt-oss-120b", lookup)).toBe("free-tier");
    expect(isFreeRef("google/gemini-3.8-flash", lookup)).toBe(true);
  });
  it("unknown providers are not free", () => {
    expect(freeKindOf("nonsense/model", lookup)).toBeUndefined();
  });
});
