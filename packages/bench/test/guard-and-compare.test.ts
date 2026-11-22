import { describe, expect, it } from "vitest";
import {
  compareBenchmarkResults,
  evaluateCostGuard,
  formatComparisonReport,
  isPaidModelRef,
} from "../src/index.js";

describe("Benchmark Cost Guard & Comparative Reporting (M5-T10)", () => {
  describe("Cost Guard (evaluateCostGuard)", () => {
    it("identifies local free models vs hosted paid models", () => {
      expect(isPaidModelRef("mock/scripted")).toBe(false);
      expect(isPaidModelRef("ollama/codellama")).toBe(false);
      expect(isPaidModelRef("llamacpp/mistral")).toBe(false);
      expect(isPaidModelRef("anthropic/claude-3-5-sonnet")).toBe(true);
      expect(isPaidModelRef("openai/gpt-4o")).toBe(true);
      expect(isPaidModelRef("google/gemini-1-5-pro")).toBe(true);
    });

    it("allows local and mock models with zero cost without --allow-paid", () => {
      const evalMock = evaluateCostGuard({
        modelRef: "mock/scripted",
        suite: "longctx",
      });
      expect(evalMock.allowed).toBe(true);
      expect(evalMock.isPaid).toBe(false);
      expect(evalMock.estimatedCostUsd).toBe(0);

      const evalOllama = evaluateCostGuard({
        modelRef: "ollama/llama3.1",
        suite: "multiagent",
      });
      expect(evalOllama.allowed).toBe(true);
      expect(evalOllama.isPaid).toBe(false);
      expect(evalOllama.estimatedCostUsd).toBe(0);
    });

    it("refuses paid hosted models when --allow-paid is not set", () => {
      const evalPaid = evaluateCostGuard({
        modelRef: "anthropic/claude-3-5-sonnet",
        suite: "longctx",
        allowPaid: false,
      });

      expect(evalPaid.allowed).toBe(false);
      expect(evalPaid.isPaid).toBe(true);
      expect(evalPaid.estimatedCostUsd).toBeGreaterThan(0);
      expect(evalPaid.reason).toContain("requires explicit '--allow-paid'");
    });

    it("refuses paid runs if estimated cost exceeds maxCostUsd", () => {
      const evalOverBudget = evaluateCostGuard({
        modelRef: "openai/gpt-4o",
        suite: "multiagent",
        allowPaid: true,
        maxCostUsd: 0.1, // ceiling lower than estimated 0.65
      });

      expect(evalOverBudget.allowed).toBe(false);
      expect(evalOverBudget.reason).toContain("exceeds maximum allowed cost cap");
    });

    it("permits paid runs when --allow-paid is true and within maxCost budget", () => {
      const evalAllowed = evaluateCostGuard({
        modelRef: "openai/gpt-4o",
        suite: "longctx",
        allowPaid: true,
        maxCostUsd: 2.0,
      });

      expect(evalAllowed.allowed).toBe(true);
      expect(evalAllowed.isPaid).toBe(true);
      expect(evalAllowed.estimatedCostUsd).toBe(0.45);
    });
  });

  describe("Comparative Reporting (compareBenchmarkResults)", () => {
    it("compares baseline and current results, computing deltas and regressions", () => {
      const baseline = {
        suite: "longctx",
        metrics: {
          filesChangedExactness: 1.0,
          taskStateRetention: 1.0,
          recallAt10: 1.0,
          durationMs: 3600,
        },
      };

      const currentWithImprovement = {
        suite: "longctx",
        metrics: {
          filesChangedExactness: 1.0,
          taskStateRetention: 1.0,
          recallAt10: 1.0,
          durationMs: 3200, // lower duration is IMPROVED
        },
      };

      const comparison = compareBenchmarkResults(
        baseline,
        currentWithImprovement,
        "m2-baseline",
        "current-run",
      );

      expect(comparison.hasRegressions).toBe(false);
      expect(comparison.deltas).toHaveLength(4);

      const durationDelta = comparison.deltas.find((d) => d.metric === "durationMs");
      expect(durationDelta).toBeDefined();
      expect(durationDelta?.status).toBe("IMPROVED");
      expect(durationDelta?.delta).toBe(-400);

      const exactnessDelta = comparison.deltas.find((d) => d.metric === "filesChangedExactness");
      expect(exactnessDelta?.status).toBe("PASS");
      expect(exactnessDelta?.delta).toBe(0);
    });

    it("flags regressions when critical accuracy metrics drop", () => {
      const baseline = {
        suite: "multiagent",
        metrics: {
          completion: 1.0,
          conflictRateDisjoint: 0.0,
          unverifiedDone: 0,
        },
      };

      const degraded = {
        suite: "multiagent",
        metrics: {
          completion: 0.85, // dropped!
          conflictRateDisjoint: 0.0,
          unverifiedDone: 2, // regression!
        },
      };

      const comparison = compareBenchmarkResults(baseline, degraded);
      expect(comparison.hasRegressions).toBe(true);

      const completionDelta = comparison.deltas.find((d) => d.metric === "completion");
      expect(completionDelta?.status).toBe("REGRESSION");

      const unverifiedDelta = comparison.deltas.find((d) => d.metric === "unverifiedDone");
      expect(unverifiedDelta?.status).toBe("REGRESSION");

      const report = formatComparisonReport(comparison);
      expect(report).toContain("REGRESSIONS DETECTED");
      expect(report).toContain("❌ REGRESSION");
    });
  });
});
