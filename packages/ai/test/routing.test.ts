import { describe, expect, it } from "vitest";
import {
  classifyTaskComplexity,
  evaluateRouting,
  FallbackManager,
  resolveModelForRole,
} from "../src/routing/index.js";

describe("Model Routing & Roles (M5-T08)", () => {
  it("resolves per-role models with fallback to main", () => {
    const settings = {
      model: {
        main: "openai/gpt-4o",
        plan: "anthropic/claude-3-5-sonnet",
        summarize: "google/gemini-2.0-flash",
      },
    };

    expect(resolveModelForRole("main", settings)).toBe("openai/gpt-4o");
    expect(resolveModelForRole("plan", settings)).toBe("anthropic/claude-3-5-sonnet");
    expect(resolveModelForRole("summarize", settings)).toBe("google/gemini-2.0-flash");

    // Unset role falls back to main
    expect(resolveModelForRole("review", settings)).toBe("openai/gpt-4o");
    expect(resolveModelForRole("subagent", settings)).toBe("openai/gpt-4o");
    expect(resolveModelForRole("title", settings)).toBe("openai/gpt-4o");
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

  it("suggests lighter model for trivial tasks on expensive flagship", () => {
    const rec = evaluateRouting({
      prompt: "what is the date today?",
      currentModel: "anthropic/claude-3-5-sonnet",
      mode: "suggest",
      availableModels: ["google/gemini-2.0-flash", "anthropic/claude-3-5-sonnet"],
    });

    expect(rec.action).toBe("switch");
    expect(rec.suggestedModel).toBe("google/gemini-2.0-flash");
    expect(rec.estimatedCostRatio).toBeLessThan(1.0);
  });

  it("suggests reasoning model for proof/concurrency questions on lightweight model", () => {
    const rec = evaluateRouting({
      prompt: "prove the deadlock freedom of this concurrent lock table invariant",
      currentModel: "google/gemini-2.0-flash",
      mode: "suggest",
      availableModels: ["google/gemini-2.0-flash", "openai/o1"],
    });

    expect(rec.action).toBe("switch");
    expect(rec.suggestedModel).toBe("openai/o1");
    expect(rec.complexity).toBe("reasoning");
  });

  it("keeps current model when routing is off or current model is optimal", () => {
    const recOff = evaluateRouting({
      prompt: "what is the date today?",
      currentModel: "anthropic/claude-3-5-sonnet",
      mode: "off",
    });
    expect(recOff.action).toBe("keep");

    const recStandard = evaluateRouting({
      prompt: "add a unit test for this utility function",
      currentModel: "openai/gpt-4o",
      mode: "suggest",
    });
    expect(recStandard.action).toBe("keep");
  });
});

describe("FallbackManager (Automatic Provider & Model Fallback)", () => {
  const manager = new FallbackManager();

  it("identifies fallback triggers (rate limits, outages, quotas)", () => {
    expect(manager.isFallbackTrigger(new Error("HTTP 429: Rate limit exceeded"))).toBe(true);
    expect(manager.isFallbackTrigger(new Error("503: Service Unavailable"))).toBe(true);
    expect(manager.isFallbackTrigger(new Error("Quota exceeded for account"))).toBe(true);
    expect(manager.isFallbackTrigger(new Error("fetch failed: ECONNREFUSED"))).toBe(true);

    // Non-transient errors should not trigger automatic fallback
    expect(manager.isFallbackTrigger(new Error("Invalid JSON in prompt"))).toBe(false);
  });

  it("resolves next available fallback model in cross-provider chain", () => {
    const fallback = manager.resolveFallback(
      "anthropic/claude-3-5-sonnet",
      new Error("429 Too Many Requests"),
      ["openai/gpt-4o", "google/gemini-2.0-flash"],
    );

    expect(fallback).not.toBeNull();
    expect(fallback?.fromModel).toBe("anthropic/claude-3-5-sonnet");
    expect(fallback?.toModel).toBe("openai/gpt-4o");
    expect(fallback?.toProvider).toBe("openai");

    if (!fallback) throw new Error("Expected fallback result");
    const notice = manager.formatFallbackNotice(fallback);
    expect(notice).toContain("[FALLBACK]");
    expect(notice).toContain("Switched from anthropic/claude-3-5-sonnet to openai/gpt-4o");
  });

  it("returns null if error is not a fallback trigger or no candidates available", () => {
    const noTrigger = manager.resolveFallback(
      "openai/gpt-4o",
      new Error("Malformed prompt content"),
    );
    expect(noTrigger).toBeNull();
  });
});
