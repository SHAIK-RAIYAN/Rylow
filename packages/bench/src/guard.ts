/**
 * Cost Guard & Budget Protection for Benchmark Suites.
 * Normative reference: docs/blueprint/quality/BENCHMARKS.md §1, §10, CANONICAL_SPEC §1
 */

export interface CostGuardOptions {
  modelRef: string;
  suite: string;
  allowPaid?: boolean | undefined;
  maxCostUsd?: number | undefined;
  runs?: number | undefined;
}

export interface CostGuardEvaluation {
  allowed: boolean;
  isPaid: boolean;
  estimatedCostUsd: number;
  reason?: string | undefined;
}

const LOCAL_FREE_PREFIXES = ["mock/", "ollama/", "llamacpp/", "vllm/", "lmstudio/", "local/"];

/** Suites that never call a model: free whatever --model says. */
const OFFLINE_SUITES = new Set(["startup", "render", "memory", "streaming", "perf", "tui-s1"]);

/**
 * Checks whether a given model reference is a local/free model or a paid hosted model.
 */
export function isPaidModelRef(modelRef: string): boolean {
  const normalized = modelRef.trim().toLowerCase();
  // OpenRouter ":free" ids cost nothing (rate limited, but $0).
  if (normalized.endsWith(":free")) return false;
  for (const prefix of LOCAL_FREE_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      return false;
    }
  }
  return true;
}

/**
 * Estimates nominal benchmark cost per suite for hosted models.
 */
export function estimateSuiteCostUsd(suite: string, modelRef: string, runs = 1): number {
  if (!isPaidModelRef(modelRef) || OFFLINE_SUITES.has(suite)) {
    return 0;
  }

  // Estimated tokens per run
  let costPerRun = 0.5; // default estimate
  switch (suite) {
    case "longctx":
      // ~4 compaction cycles with ~40k tokens
      costPerRun = 0.45;
      break;
    case "multiagent":
      // 20 tasks delegated across subagents
      costPerRun = 0.65;
      break;
    case "edit":
      costPerRun = 0.25;
      break;
    case "swe-mini":
      // ~8 tiny tasks, a few turns each
      costPerRun = 0.3;
      break;
    case "recovery":
      costPerRun = 0.35;
      break;
    case "tools-schema":
      costPerRun = 0.15;
      break;
    default:
      costPerRun = 0.5;
  }

  return Number((costPerRun * runs).toFixed(4));
}

/**
 * Evaluates whether a benchmark run is allowed or blocked by the cost guard.
 */
export function evaluateCostGuard(options: CostGuardOptions): CostGuardEvaluation {
  const runs = options.runs ?? 1;
  const maxCost = options.maxCostUsd ?? 1.0;
  // A typo like "--max-cost 1usd" gives NaN, which would pass every comparison: refuse it.
  if (!Number.isFinite(maxCost) || maxCost <= 0) {
    return {
      allowed: false,
      isPaid: isPaidModelRef(options.modelRef),
      estimatedCostUsd: 0,
      reason: "Invalid --max-cost: use a positive number of dollars, e.g. --max-cost 1.5.",
    };
  }
  if (!Number.isFinite(runs) || runs <= 0 || !Number.isInteger(runs)) {
    return {
      allowed: false,
      isPaid: isPaidModelRef(options.modelRef),
      estimatedCostUsd: 0,
      reason: "Invalid --runs: use a whole number above 0.",
    };
  }
  const estimatedCost = estimateSuiteCostUsd(options.suite, options.modelRef, runs);
  const isPaid = estimatedCost > 0;

  if (!isPaid) {
    return {
      allowed: true,
      isPaid: false,
      estimatedCostUsd: 0,
    };
  }

  // If model is paid but user did not specify --allow-paid
  if (!options.allowPaid) {
    return {
      allowed: false,
      isPaid: true,
      estimatedCostUsd: estimatedCost,
      reason: `Benchmark on hosted model '${options.modelRef}' rejected: requires explicit '--allow-paid' flag. Estimated cost: $${estimatedCost.toFixed(2)}.`,
    };
  }

  // If estimated cost exceeds user-provided or default --max-cost
  if (estimatedCost > maxCost) {
    return {
      allowed: false,
      isPaid: true,
      estimatedCostUsd: estimatedCost,
      reason: `Estimated benchmark cost ($${estimatedCost.toFixed(2)}) exceeds maximum allowed cost cap ($${maxCost.toFixed(2)}). Increase --max-cost or reduce --runs.`,
    };
  }

  return {
    allowed: true,
    isPaid: true,
    estimatedCostUsd: estimatedCost,
  };
}
