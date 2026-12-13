import { describe, expect, it } from "vitest";
import { ModelCatalog } from "../src/catalog/catalog.js";
import { defaultRegistry } from "../src/index.js";
import {
  buildFallbackChain,
  classifyTaskComplexity,
  defaultCatalogModel,
  evaluateRouting,
  FallbackManager,
  resolveModelForRole,
} from "../src/routing/index.js";

// Every model id below comes from the seed catalog, never from a literal: when the
// seed moves to newer models these tests follow it.
const catalog = new ModelCatalog({ registry: defaultRegistry });
const anthropicDefault = catalog.defaultFor("anthropic") as string;
const openaiDefault = catalog.defaultFor("openai") as string;
const googleDefault = catalog.defaultFor("google") as string;

/** The cheapest and the dearest priced model of one provider, by output price. */
function cheapestAndDearest(provider: string): { cheap: string; dear: string } {
  const priced = catalog
    .listModels({ provider })
    .filter((m) => m.ref && typeof m.pricing?.outputPerM === "number")
    .sort((a, b) => (a.pricing?.outputPerM ?? 0) - (b.pricing?.outputPerM ?? 0));
  return { cheap: priced[0]?.ref as string, dear: priced[priced.length - 1]?.ref as string };
}
const { cheap, dear } = cheapestAndDearest("anthropic");

describe("seed catalog gives the ids these tests use", () => {
  it("has defaults and a clear price gap", () => {
    expect(anthropicDefault).toBeTruthy();
    expect(openaiDefault).toBeTruthy();
    expect(googleDefault).toBeTruthy();
    expect(cheap).not.toBe(dear);
    const price = (ref: string) => catalog.getModel(ref)?.pricing?.outputPerM ?? 0;
    expect(price(dear)).toBeGreaterThanOrEqual(price(cheap) * 3);
  });
});

describe("Model Routing & Roles (M5-T08)", () => {
  it("resolves per-role models with fallback to main", () => {
    const settings = {
      model: { main: openaiDefault, plan: anthropicDefault, summarize: googleDefault },
    };

    expect(resolveModelForRole("main", settings)).toBe(openaiDefault);
    expect(resolveModelForRole("plan", settings)).toBe(anthropicDefault);
    expect(resolveModelForRole("summarize", settings)).toBe(googleDefault);

    // Unset role falls back to main
    expect(resolveModelForRole("review", settings)).toBe(openaiDefault);
    expect(resolveModelForRole("subagent", settings)).toBe(openaiDefault);
    expect(resolveModelForRole("title", settings)).toBe(openaiDefault);
  });

  it("picks the catalog default (never a hard-coded id) when no main model is configured", () => {
    const fromCatalog = defaultCatalogModel(catalog);
    expect(fromCatalog).toBeTruthy();
    expect(catalog.getModel(fromCatalog as string)).toBeDefined();
    expect(resolveModelForRole("main", {}, catalog)).toBe(fromCatalog);
    expect(() => resolveModelForRole("main", {})).toThrow(/MODEL_UNRESOLVED/);
  });

  it("classifies task complexity accurately", () => {
    expect(classifyTaskComplexity("hi")).toBe("trivial");
    expect(classifyTaskComplexity("fix the typo on line 12")).toBe("standard");
    expect(classifyTaskComplexity("refactor authentication architecture across all packages")).toBe(
      "complex",
    );
    expect(
      classifyTaskComplexity("prove the deadlock freedom of this concurrent lock table invariant"),
    ).toBe("reasoning");
  });

  it("suggests the cheaper model for trivial tasks on an expensive one", () => {
    const rec = evaluateRouting({
      prompt: "what is the date today?",
      currentModel: dear,
      mode: "suggest",
      availableModels: [cheap, dear],
      catalog,
    });

    expect(rec.action).toBe("switch");
    expect(rec.suggestedModel).toBe(cheap);
    expect(rec.estimatedCostRatio).toBeLessThan(1.0);
  });

  it("suggests the stronger model for proof/concurrency questions on a small one", () => {
    const rec = evaluateRouting({
      prompt: "prove the deadlock freedom of this concurrent lock table invariant",
      currentModel: cheap,
      mode: "suggest",
      availableModels: [cheap, dear],
      catalog,
    });

    expect(rec.action).toBe("switch");
    expect(rec.suggestedModel).toBe(dear);
    expect(rec.complexity).toBe("reasoning");
  });

  it("keeps the current model when routing is off, when nothing is clearly cheaper, or with no signal", () => {
    expect(
      evaluateRouting({
        prompt: "what is the date today?",
        currentModel: dear,
        mode: "off",
      }).action,
    ).toBe("keep");

    // Nothing to switch to: only the current model is available.
    expect(
      evaluateRouting({
        prompt: "what is the date today?",
        currentModel: dear,
        mode: "suggest",
        availableModels: [dear],
        catalog,
      }).action,
    ).toBe("keep");

    // Unknown ids, no catalog, no name signal: never invent a target.
    const unknown = evaluateRouting({
      prompt: "prove the deadlock freedom of this concurrent lock table invariant",
      currentModel: "custom/unknown-model",
      mode: "suggest",
    });
    expect(unknown.action).toBe("keep");
    expect(unknown.suggestedModel).toBe("custom/unknown-model");

    expect(
      evaluateRouting({
        prompt: "add a unit test for this utility function",
        currentModel: dear,
        mode: "suggest",
        catalog,
      }).action,
    ).toBe("keep");
  });
});

describe("FallbackManager (Automatic Provider & Model Fallback)", () => {
  const manager = new FallbackManager({}, catalog);

  it("identifies fallback triggers (rate limits, outages, quotas)", () => {
    expect(manager.isFallbackTrigger(new Error("HTTP 429: Rate limit exceeded"))).toBe(true);
    expect(manager.isFallbackTrigger(new Error("503: Service Unavailable"))).toBe(true);
    expect(manager.isFallbackTrigger(new Error("Quota exceeded for account"))).toBe(true);
    expect(manager.isFallbackTrigger(new Error("fetch failed: ECONNREFUSED"))).toBe(true);

    // Non-transient errors should not trigger automatic fallback
    expect(manager.isFallbackTrigger(new Error("Invalid JSON in prompt"))).toBe(false);
  });

  it("builds the default chain from the catalog: other providers' recommended models", () => {
    const chain = buildFallbackChain(catalog, anthropicDefault);
    expect(chain).toContain(openaiDefault);
    expect(chain).toContain(googleDefault);
    expect(chain).not.toContain(anthropicDefault);
    for (const ref of chain) expect(catalog.getModel(ref)).toBeDefined();
    expect(chain.some((ref) => ref.startsWith("mock/"))).toBe(false);
  });

  it("resolves the next available fallback model in the cross-provider chain", () => {
    const available = [openaiDefault, googleDefault];
    const expected = buildFallbackChain(catalog, anthropicDefault).find((ref) =>
      available.includes(ref),
    ) as string;
    const fallback = manager.resolveFallback(
      anthropicDefault,
      new Error("429 Too Many Requests"),
      available,
    );

    expect(fallback).not.toBeNull();
    expect(fallback?.fromModel).toBe(anthropicDefault);
    expect(fallback?.toModel).toBe(expected);
    expect(fallback?.toProvider).toBe(expected.split("/")[0]);

    if (!fallback) throw new Error("Expected fallback result");
    const notice = manager.formatFallbackNotice(fallback);
    expect(notice).toContain("[FALLBACK]");
    expect(notice).toContain(`Switched from ${anthropicDefault} to ${expected}`);
  });

  it("honors custom chains, and has none without a catalog", () => {
    const custom = new FallbackManager({ [anthropicDefault]: [googleDefault] });
    expect(custom.resolveFallback(anthropicDefault, new Error("503 overloaded"))?.toModel).toBe(
      googleDefault,
    );
    expect(
      new FallbackManager().resolveFallback(anthropicDefault, new Error("503 overloaded")),
    ).toBeNull();
  });

  it("returns null if error is not a fallback trigger or no candidates are available", () => {
    expect(
      manager.resolveFallback(openaiDefault, new Error("Malformed prompt content")),
    ).toBeNull();
    expect(manager.resolveFallback(openaiDefault, new Error("429"), ["nobody/home"])).toBeNull();
  });
});
