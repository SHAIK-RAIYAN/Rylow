import type { ModelInfo } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { calculateTokenCost, UsageMeter } from "../src/meter.js";

describe("Token Usage & Cost Meter (M3-T12)", () => {
  it("calculates cost accurately with input, output, and cached input tokens", () => {
    const model: ModelInfo = {
      ref: "anthropic/claude-opus-5-5",
      id: "claude-opus-5-5",
      name: "Claude Opus 5.5",
      provider: "anthropic",
      family: "anthropic-messages",
      contextWindow: 1000000,
      maxOutput: 128000,
      caps: {
        tools: true,
        parallelTools: true,
        toolChoice: ["auto", "none"],
        forcedToolChoice: false,
        vision: true,
        jsonSchema: true,
        promptCache: "explicit",
        samplingParams: false,
        prefill: false,
        reasoning: null,
      },
      pricing: {
        currency: "USD",
        inputPerM: 4.0,
        outputPerM: 20.0,
        cachedInputPerM: 0.2,
        asOf: "2026-11-03",
        source: "https://anthropic.com/pricing",
      },
      freeTier: null,
      availability: "listed",
      evidence: "verified",
      verifiedAt: "2026-11-15",
      source: "seed",
    };

    // 10,000 input, 1,000 output, 50,000 cached read
    // Input: 10000 * 4 / 1M = 0.04
    // Output: 1000 * 20 / 1M = 0.02
    // Cached: 50000 * 0.2 / 1M = 0.01
    // Total = 0.07
    const result = calculateTokenCost(
      model,
      { input: 10000, output: 1000, cacheRead: 50000 },
      { referenceDate: new Date("2026-11-10T00:00:00Z") },
    );

    expect(result.costUsd).toBe(0.07);
    expect(result.costSource).toBe("catalog");
    expect(result.stalePrice).toBe(false);
  });

  it("applies scheduled price changes after effective date (MC-6)", () => {
    const model: ModelInfo = {
      ref: "google/gemini-4-carbon",
      id: "gemini-4-carbon",
      name: "Gemini 4 Carbon",
      provider: "google",
      family: "google-genai",
      contextWindow: 1000000,
      maxOutput: 64000,
      caps: {
        tools: true,
        parallelTools: true,
        toolChoice: ["auto", "none"],
        forcedToolChoice: true,
        vision: true,
        jsonSchema: true,
        promptCache: "implicit",
        samplingParams: true,
        prefill: false,
        reasoning: null,
      },
      pricing: {
        currency: "USD",
        inputPerM: 2.0,
        outputPerM: 6.0,
        scheduledChanges: [
          {
            effective: "2026-12-01",
            inputPerM: 4.0, // Double input price after Dec 1
            note: "scheduled increase",
          },
        ],
        asOf: "2026-11-15",
        source: "https://aistudio.google.com/pricing",
      },
      freeTier: null,
      availability: "listed",
      evidence: "verified",
      verifiedAt: "2026-11-15",
      source: "seed",
    };

    // Before effective date (2026-11-20): input rate is $2/M
    const beforeChange = calculateTokenCost(
      model,
      { input: 1_000_000, output: 0 },
      { referenceDate: new Date("2026-11-20T00:00:00Z") },
    );
    expect(beforeChange.costUsd).toBe(2.0);

    // After effective date (2026-12-05): input rate is $4/M
    const afterChange = calculateTokenCost(
      model,
      { input: 1_000_000, output: 0 },
      { referenceDate: new Date("2026-12-05T00:00:00Z") },
    );
    expect(afterChange.costUsd).toBe(4.0);
  });

  it("applies tiered pricing for tokens above threshold", () => {
    const model: ModelInfo = {
      ref: "anthropic/claude-haiku-5-5",
      id: "claude-haiku-5-5",
      name: "Claude Haiku 5.5",
      provider: "anthropic",
      family: "anthropic-messages",
      contextWindow: 1000000,
      maxOutput: 128000,
      caps: {
        tools: true,
        parallelTools: true,
        toolChoice: ["auto", "none"],
        forcedToolChoice: true,
        vision: true,
        jsonSchema: true,
        promptCache: "explicit",
        samplingParams: false,
        prefill: false,
        reasoning: null,
      },
      pricing: {
        currency: "USD",
        inputPerM: 0.1,
        outputPerM: 0.5,
        tiers: [
          {
            aboveInputTokens: 100000,
            inputPerM: 0.5,
            outputPerM: 2.5,
          },
        ],
        asOf: "2026-11-03",
        source: "https://anthropic.com/pricing",
      },
      freeTier: null,
      availability: "listed",
      evidence: "verified",
      verifiedAt: "2026-11-15",
      source: "seed",
    };

    // 200,000 input tokens: the prompt is over the 100K threshold, so the
    // whole request is billed at the tier rate (Anthropic pricing docs:
    // "A request whose prompt is over 100,000 tokens pays higher prices").
    // 200,000 at $0.50/M = $0.10
    const tiered = calculateTokenCost(
      model,
      { input: 200000, output: 0 },
      { referenceDate: new Date("2026-11-10T00:00:00Z") },
    );
    expect(tiered.costUsd).toBe(0.1);

    // At or below the threshold the base rate applies.
    const base = calculateTokenCost(
      model,
      { input: 100000, output: 0 },
      { referenceDate: new Date("2026-11-10T00:00:00Z") },
    );
    expect(base.costUsd).toBe(0.01);
  });

  it("evaluates free tiers and local providers as $0.00", () => {
    // 1. Ollama local model
    const ollamaModel: ModelInfo = {
      ref: "ollama/llama3.3",
      id: "llama3.3",
      name: "Llama 3.3",
      provider: "ollama",
      family: "openai-chat",
      contextWindow: 128000,
      maxOutput: 4096,
      caps: {
        tools: true,
        parallelTools: false,
        toolChoice: ["auto", "none"],
        forcedToolChoice: true,
        vision: false,
        jsonSchema: false,
        promptCache: "none",
        samplingParams: true,
        prefill: false,
        reasoning: null,
      },
      pricing: null,
      freeTier: {
        available: true,
        dataUsedForTraining: false,
        limitsNote: "local",
        asOf: "2026-11-15",
        source: "local",
      },
      availability: "listed",
      evidence: "verified",
      verifiedAt: "2026-11-15",
      source: "live",
    };

    const localCost = calculateTokenCost(ollamaModel, {
      input: 50000,
      output: 5000,
    });
    expect(localCost.costUsd).toBe(0);
    expect(localCost.costSource).toBe("free");

    // 2. Google free tier with null pricing
    const freeGemini: ModelInfo = {
      ref: "google/gemini-3.5-flash-lite",
      id: "gemini-3.5-flash-lite",
      name: "Gemini 3.5 Flash Lite",
      provider: "google",
      family: "google-genai",
      contextWindow: null,
      maxOutput: null,
      caps: {
        tools: true,
        parallelTools: true,
        toolChoice: ["auto", "none"],
        forcedToolChoice: true,
        vision: true,
        jsonSchema: true,
        promptCache: "implicit",
        samplingParams: true,
        prefill: false,
        reasoning: null,
      },
      pricing: null,
      freeTier: {
        available: true,
        dataUsedForTraining: true,
        limitsNote: "free tier limits",
        asOf: "2026-11-15",
        source: "https://aistudio.google.com",
      },
      availability: "listed",
      evidence: "verified",
      verifiedAt: "2026-11-15",
      source: "seed",
    };

    const freeCost = calculateTokenCost(freeGemini, {
      input: 20000,
      output: 2000,
    });
    expect(freeCost.costUsd).toBe(0);
    expect(freeCost.costSource).toBe("free");
  });

  it("returns costUsd: null and costSource: 'unknown' for null prices (never $0.00)", () => {
    const unknownModel: ModelInfo = {
      ref: "xai/grok-4.7",
      id: "grok-4.7",
      name: "Grok 4.7",
      provider: "xai",
      family: "openai-responses",
      contextWindow: null,
      maxOutput: null,
      caps: {
        tools: true,
        parallelTools: true,
        toolChoice: ["auto", "none"],
        forcedToolChoice: true,
        vision: false,
        jsonSchema: false,
        promptCache: "none",
        samplingParams: false,
        prefill: false,
        reasoning: null,
      },
      pricing: null,
      freeTier: null,
      availability: "listed",
      evidence: "primary-unverified",
      verifiedAt: "2026-11-15",
      source: "seed",
    };

    const result = calculateTokenCost(unknownModel, {
      input: 10000,
      output: 2000,
    });
    expect(result.costUsd).toBeNull();
    expect(result.costSource).toBe("unknown");
  });

  it("flags stale prices when asOf is older than 45 days", () => {
    const staleModel: ModelInfo = {
      ref: "openai/legacy-gpt",
      id: "legacy-gpt",
      name: "Legacy GPT",
      provider: "openai",
      family: "openai-chat",
      contextWindow: 128000,
      maxOutput: 4096,
      caps: {
        tools: true,
        parallelTools: true,
        toolChoice: ["auto", "none"],
        forcedToolChoice: true,
        vision: false,
        jsonSchema: false,
        promptCache: "none",
        samplingParams: true,
        prefill: false,
        reasoning: null,
      },
      pricing: {
        currency: "USD",
        inputPerM: 5.0,
        outputPerM: 15.0,
        asOf: "2026-09-01", // Older than 45 days from Nov 15
        source: "https://openai.com",
      },
      freeTier: null,
      availability: "listed",
      evidence: "verified",
      verifiedAt: "2026-09-01",
      source: "seed",
    };

    const result = calculateTokenCost(
      staleModel,
      { input: 1000, output: 500 },
      { referenceDate: new Date("2026-11-15T00:00:00Z") },
    );
    expect(result.stalePrice).toBe(true);
  });

  it("enforces budgets, emitting budget.warning at 80% and budget.exceeded at 100%", () => {
    const meter = new UsageMeter({
      maxCostUsd: 1.0,
      maxTurns: 10,
    });

    // Turn 1: $0.50 (50%) -> no event
    const events1 = meter.record({
      agent: "main",
      role: "main",
      modelRef: "test/model",
      inputTokens: 1000,
      outputTokens: 500,
      costUsd: 0.5,
      costSource: "catalog",
      latencyMs: 120,
      ttftMs: 40,
      estimated: false,
      timestamp: new Date().toISOString(),
    });
    expect(events1).toHaveLength(0);

    // Turn 2: another $0.35 -> $0.85 total (85%) -> triggers budget.warning
    const events2 = meter.record({
      agent: "main",
      role: "main",
      modelRef: "test/model",
      inputTokens: 1000,
      outputTokens: 500,
      costUsd: 0.35,
      costSource: "catalog",
      latencyMs: 110,
      ttftMs: 35,
      estimated: false,
      timestamp: new Date().toISOString(),
    });
    expect(events2).toHaveLength(1);
    expect(events2[0]?.type).toBe("budget.warning");
    expect(events2[0]?.data.metric).toBe("cost");

    // Turn 3: another $0.20 -> $1.05 total (105%) -> triggers budget.exceeded
    const events3 = meter.record({
      agent: "main",
      role: "main",
      modelRef: "test/model",
      inputTokens: 1000,
      outputTokens: 500,
      costUsd: 0.2,
      costSource: "catalog",
      latencyMs: 105,
      ttftMs: 30,
      estimated: false,
      timestamp: new Date().toISOString(),
    });
    expect(events3).toHaveLength(1);
    expect(events3[0]?.type).toBe("budget.exceeded");
    expect(events3[0]?.data.metric).toBe("cost");

    const status = meter.getStatus();
    expect(status.isExceeded).toBe(true);
    expect(status.exceededMetric).toBe("cost");
  });

  it("blocks pre-flight if projected tokens would exceed remaining budget", () => {
    const meter = new UsageMeter({ maxCostUsd: 0.1 });

    const model: ModelInfo = {
      ref: "test/expensive",
      id: "expensive",
      name: "Expensive Model",
      provider: "test",
      family: "openai-chat",
      contextWindow: 128000,
      maxOutput: 4096,
      caps: {
        tools: true,
        parallelTools: false,
        toolChoice: ["auto", "none"],
        forcedToolChoice: true,
        vision: false,
        jsonSchema: false,
        promptCache: "none",
        samplingParams: true,
        prefill: false,
        reasoning: null,
      },
      pricing: {
        currency: "USD",
        inputPerM: 50.0,
        outputPerM: 200.0,
        asOf: "2026-11-15",
        source: "test",
      },
      freeTier: null,
      availability: "listed",
      evidence: "verified",
      verifiedAt: "2026-11-15",
      source: "seed",
    };

    // Pre-flight for 10,000 input + 1,000 output:
    // 10,000 * 50 / 1M = 0.50 + 1,000 * 200 / 1M = 0.20 -> total 0.70
    // Remaining budget is 0.10 -> should be rejected!
    const preflight = meter.checkPreflight(model, {
      input: 10000,
      maxOutput: 1000,
    });
    expect(preflight.allowed).toBe(false);
    expect(preflight.reason).toContain("exceeds remaining budget");
  });
});
