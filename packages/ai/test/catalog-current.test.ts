import { describe, expect, it } from "vitest";
import { ModelCatalog, SEED_CATALOG } from "../src/catalog/index.js";
import { buildAnthropicRequest } from "../src/codecs/anthropic-messages.js";
import { buildGeminiRequest } from "../src/codecs/google-genai.js";
import { buildOpenAIResponsesRequest } from "../src/codecs/openai-responses.js";
import { resolveModelInfo } from "../src/model-info.js";
import { ProviderRegistry } from "../src/registry.js";
import type { NormalizedRequest } from "../src/types.js";

/** Hosted providers that must each have a current, recommended catalog model. */
const HOSTED = [
  "openai",
  "anthropic",
  "google",
  "xai",
  "deepseek",
  "mistral",
  "qwen",
  "moonshot",
  "zai",
  "groq",
  "cerebras",
  "together",
  "fireworks",
  "openrouter",
];

/** Retired ids the pickers and defaults used to offer. */
const RETIRED = [
  "gpt-4o",
  "gpt-4o-mini",
  "o3-mini",
  "claude-3-5-sonnet",
  "claude-3-7-sonnet",
  "claude-3-5-haiku",
  "anthropic/claude-3.5-sonnet",
  "grok-2",
  "grok-2-1212",
  "gemini-2.0-flash",
  "gemini-2.5-flash",
  "gemini-2.5-pro",
  "glm-4-plus",
  "llama3.3-70b",
  "moonshot-v1-auto",
  "deepseek-reasoner",
];

function request(ref: string, effort?: NormalizedRequest["effort"]): NormalizedRequest {
  const registry = new ProviderRegistry();
  const model = resolveModelInfo(ref, new ModelCatalog({ registry }), registry);
  if (!model) throw new Error(`no model info for ${ref}`);
  return {
    model: { ...model, id: ref.slice(ref.indexOf("/") + 1) },
    system: [],
    messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [],
    toolChoice: "auto",
    ...(effort ? { effort } : {}),
    maxOutputTokens: 1024,
    metadata: { sessionId: "s", agentId: "main", role: "main" },
  };
}

describe("Seed catalog is current and honest (P06-T09)", () => {
  it("every verified entry has a context window, an official source URL and a check date", () => {
    for (const m of SEED_CATALOG.models) {
      if (m.evidence !== "verified" || m.provider === "mock") continue;
      expect(m.contextWindow, m.ref).toBeGreaterThan(0);
      expect(m.sourceUrl, m.ref).toMatch(/^https:\/\//);
      expect(m.verifiedAt, m.ref).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("contains no retired model ids", () => {
    const ids = SEED_CATALOG.models.map((m) => m.ref?.slice(m.ref.indexOf("/") + 1));
    for (const retired of RETIRED) expect(ids).not.toContain(retired);
  });

  it("defaultFor returns a verified catalog entry for every hosted provider", () => {
    const registry = new ProviderRegistry();
    const catalog = new ModelCatalog({ registry });
    for (const id of HOSTED) {
      const ref = catalog.defaultFor(id);
      expect(ref, id).toBeDefined();
      const entry = catalog.getModel(ref ?? "");
      expect(entry?.evidence, id).toBe("verified");
      expect(entry?.provider, id).toBe(id);
    }
  });

  it("each provider's defaultModel is the catalog default (no stale provider defaults)", () => {
    const registry = new ProviderRegistry();
    const catalog = new ModelCatalog({ registry });
    for (const id of HOSTED) {
      const def = registry.get(id);
      expect(catalog.defaultFor(id), id).toBe(`${id}/${def?.defaultModel}`);
      expect(RETIRED, id).not.toContain(def?.defaultModel);
    }
  });

  it("pickers offer verified models only, recommended first", () => {
    const catalog = new ModelCatalog({ registry: new ProviderRegistry() });
    const refs = catalog.pickerModels().map((m) => m.ref);
    expect(refs).not.toContain("zai/glm-5.3-flash"); // primary-unverified
    expect(refs).not.toContain("mistral/codestral-latest"); // unverified and retiring
    expect(refs).not.toContain("mock/echo");
    expect(catalog.pickerModels("google")[0]?.ref).toBe(catalog.defaultFor("google"));
  });
});

describe("Catalog effort mappings reach the wire (P06-T09)", () => {
  it("Anthropic: output_config.effort from the catalog mapping", () => {
    const body = buildAnthropicRequest(request("anthropic/claude-sonnet-5-5", "high")) as {
      output_config?: { effort?: string };
    };
    expect(body.output_config?.effort).toBe("high");
  });

  it("OpenAI Responses: reasoning.effort from the catalog mapping", () => {
    const body = buildOpenAIResponsesRequest(request("openai/gpt-6.3-astra", "max")) as {
      reasoning?: { effort?: string };
    };
    expect(body.reasoning?.effort).toBe("max");
  });

  it("xAI: max maps to the model's top level (xhigh)", () => {
    const body = buildOpenAIResponsesRequest(request("xai/grok-4.7", "max")) as {
      reasoning?: { effort?: string };
    };
    expect(body.reasoning?.effort).toBe("xhigh");
  });

  it("Gemini 3.x / 4: thinkingConfig.thinkingLevel, and no level when none is set", () => {
    const withLevel = buildGeminiRequest(request("google/gemini-3.8-flash", "low")).body;
    expect(withLevel.generationConfig?.thinkingConfig).toEqual({
      includeThoughts: true,
      thinkingLevel: "low",
    });

    // gemini-3.8-flash rejects "minimal": the catalog maps it to nothing.
    const minimal = buildGeminiRequest(request("google/gemini-3.8-flash", "minimal")).body;
    expect(minimal.generationConfig?.thinkingConfig).toEqual({ includeThoughts: true });

    const unset = buildGeminiRequest(request("google/gemini-3.8-flash")).body;
    expect(unset.generationConfig?.thinkingConfig).toEqual({ includeThoughts: true });
  });
});
