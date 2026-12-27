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
          durationMs: 2000, // clearly lower duration is IMPROVED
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
      expect(durationDelta?.delta).toBe(-1600);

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

  describe("noise bands and structural metrics", () => {
    it("treats timing jitter as noise and a slower run as a note, never a failure", () => {
      const base = { suite: "longctx", metrics: { durationMs: 1000, recallAt10: 1 } };
      const jitter = compareBenchmarkResults(base, {
        suite: "longctx",
        metrics: { durationMs: 1100, recallAt10: 1 },
      });
      expect(jitter.hasRegressions).toBe(false);
      expect(jitter.deltas.find((d) => d.metric === "durationMs")?.status).toBe("PASS");
      const slow = compareBenchmarkResults(base, {
        suite: "longctx",
        metrics: { durationMs: 5000, recallAt10: 1 },
      });
      expect(slow.hasRegressions).toBe(false);
      expect(slow.deltas.find((d) => d.metric === "durationMs")?.status).toBe("NEUTRAL");
    });

    it("compares PerfMetric objects and arrays by value, not by reference", () => {
      const make = () => ({
        suite: "perf",
        metrics: {
          P5: { id: "P5", measured: 12, budget: 20, hardFail: 60, unit: "ms", passed: true },
          retentionPerCycle: [1, 1, 0.9],
        },
      });
      const same = compareBenchmarkResults(
        JSON.parse(JSON.stringify(make())),
        JSON.parse(JSON.stringify(make())),
      );
      expect(same.hasRegressions).toBe(false);
      const worse = make();
      worse.metrics.retentionPerCycle = [1, 1, 0.5];
      expect(compareBenchmarkResults(make(), worse).hasRegressions).toBe(true);
    });

    it("fails on an empty baseline, a baseline of another suite, and a dropped metric", () => {
      const current = { suite: "longctx", metrics: { recallAt10: 1 } };
      expect(compareBenchmarkResults({}, current).hasRegressions).toBe(true);
      expect(
        compareBenchmarkResults({ suite: "multiagent", metrics: { recallAt10: 1 } }, current)
          .problems[0],
      ).toContain("multiagent");
      const dropped = compareBenchmarkResults(
        { suite: "longctx", metrics: { recallAt10: 1, extra: 3 } },
        current,
      );
      expect(dropped.deltas.find((d) => d.metric === "extra")?.status).toBe("REGRESSION");
    });

    it("treats false to true as an improvement and true to false as a regression", () => {
      const up = compareBenchmarkResults(
        { suite: "s", metrics: { noEventLost: false } },
        { suite: "s", metrics: { noEventLost: true } },
      );
      expect(up.deltas[0]?.status).toBe("IMPROVED");
      expect(up.hasRegressions).toBe(false);
      const down = compareBenchmarkResults(
        { suite: "s", metrics: { noEventLost: true } },
        { suite: "s", metrics: { noEventLost: false } },
      );
      expect(down.hasRegressions).toBe(true);
    });
  });

  describe("cost guard input checks and free detection", () => {
    it("refuses NaN, zero and negative --max-cost and --runs", () => {
      const base = { modelRef: "openai/gpt-4o", suite: "edit", allowPaid: true };
      expect(evaluateCostGuard({ ...base, maxCostUsd: Number("1usd") }).allowed).toBe(false);
      expect(evaluateCostGuard({ ...base, maxCostUsd: -1 }).allowed).toBe(false);
      expect(evaluateCostGuard({ ...base, runs: Number("x") }).allowed).toBe(false);
      expect(evaluateCostGuard({ ...base, runs: 0 }).allowed).toBe(false);
    });

    it("treats :free ids and offline suites as free", () => {
      expect(isPaidModelRef("openrouter/qwen/qwen3-coder:free")).toBe(false);
      const perf = evaluateCostGuard({ modelRef: "openai/gpt-5", suite: "perf" });
      expect(perf.allowed).toBe(true);
      expect(perf.estimatedCostUsd).toBe(0);
    });
  });
});
