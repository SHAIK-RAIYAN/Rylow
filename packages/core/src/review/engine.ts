import type { ModelCatalog } from "@rylow/ai";
import { dedupeAndMergeFindings } from "./dedupe.js";
import { collectReviewDiff } from "./diff.js";
import type {
  ModelReviewResult,
  MultiModelReviewResult,
  RawReviewFinding,
  ReviewOptions,
} from "./types.js";
import { verifyReviewFindings } from "./verify.js";

/**
 * Estimates cost for multi-model code review.
 * Normative reference: ROUTING_AND_BUDGETS §6
 */
export function estimateReviewCost(
  models: string[],
  diff: string,
  catalog?: ModelCatalog | undefined,
): number {
  if (models.length === 0 || diff.trim().length === 0) {
    return 0;
  }

  const estimatedInputTokens = Math.ceil(diff.length / 4) + 400;
  const estimatedOutputTokens = 600;

  let totalCost = 0;
  for (const modelRef of models) {
    const info = catalog?.getModel(modelRef);
    const inputPricePerM = info?.pricing?.inputPerM ?? 3.0;
    const outputPricePerM = info?.pricing?.outputPerM ?? 15.0;

    const modelCost =
      (estimatedInputTokens / 1_000_000) * inputPricePerM +
      (estimatedOutputTokens / 1_000_000) * outputPricePerM;
    totalCost += modelCost;
  }

  return Number(totalCost.toFixed(6));
}

/**
 * Extracts raw findings from model text response (JSON block or raw text).
 */
export function parseModelReviewResponse(text: string): RawReviewFinding[] {
  const trimmed = text.trim();

  // 1. Try parsing whole string as JSON
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed.findings)) {
      return parsed.findings;
    }
    if (Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Continue to markdown extraction
  }

  // 2. Try extracting from ```json ... ``` block
  const jsonBlockMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (jsonBlockMatch?.[1]) {
    try {
      const parsed = JSON.parse(jsonBlockMatch[1]);
      if (Array.isArray(parsed.findings)) {
        return parsed.findings;
      }
      if (Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Continue
    }
  }

  return [];
}

/**
 * Runs parallel multi-model code review on current diff or specified base ref.
 * Normative reference: CANONICAL_SPEC §5, ROUTING_AND_BUDGETS §6 (RB-9)
 */
export async function runMultiModelReview(
  options: ReviewOptions,
  catalog?: ModelCatalog | undefined,
): Promise<MultiModelReviewResult> {
  const startTime = Date.now();
  const workspaceRoot = options.workspaceRoot;
  const baseRef = options.baseRef ?? "HEAD";
  const models = options.models ?? [];
  const confirmAboveUsd = options.confirmAboveUsd ?? 0.5;

  const reviewerFn = options.reviewerFn;

  // 1. Retrieve diff
  // Tracked changes plus untracked files. A git failure throws: it must not read as "no changes".
  const diff = options.diff ?? (await collectReviewDiff(workspaceRoot, baseRef));

  // 2. Cost estimation
  const estimatedCostUsd = estimateReviewCost(models, diff, catalog);
  const requiresConfirmation = estimatedCostUsd > confirmAboveUsd;

  if (diff.trim().length === 0) {
    return {
      diff: "",
      baseRef,
      models,
      results: [],
      mergedFindings: [],
      agreementCount: 0,
      verifiedCount: 0,
      estimatedCostUsd: 0,
      requiresConfirmation: false,
      durationMs: Date.now() - startTime,
    };
  }

  // Without a real reviewer nothing can be reviewed: say so instead of reporting a clean result.
  if (!reviewerFn) {
    return {
      diff,
      baseRef,
      models,
      results: [],
      mergedFindings: [],
      agreementCount: 0,
      verifiedCount: 0,
      estimatedCostUsd: 0,
      requiresConfirmation: false,
      durationMs: Date.now() - startTime,
      error: "NO_REVIEWER",
    };
  }
  if (models.length === 0) {
    return {
      diff,
      baseRef,
      models,
      results: [],
      mergedFindings: [],
      agreementCount: 0,
      verifiedCount: 0,
      estimatedCostUsd: 0,
      requiresConfirmation: false,
      durationMs: Date.now() - startTime,
      error: "NO_MODELS",
    };
  }

  // More than one model costs more than the person may expect: ask before spending.
  if (requiresConfirmation && models.length > 1 && !options.confirmed) {
    return {
      diff,
      baseRef,
      models,
      results: [],
      mergedFindings: [],
      agreementCount: 0,
      verifiedCount: 0,
      estimatedCostUsd,
      requiresConfirmation,
      durationMs: Date.now() - startTime,
      error: "NEEDS_CONFIRMATION",
    };
  }

  // 3. Run reviewers in parallel
  const reviewTasks = models.map(async (model): Promise<ModelReviewResult> => {
    const modelStart = Date.now();
    try {
      return await reviewerFn(model, diff, workspaceRoot, options.signal);
    } catch (err) {
      return {
        model,
        findings: [],
        summary: `Reviewer failed: ${(err as Error).message}`,
        durationMs: Date.now() - modelStart,
        tokens: { input: 0, output: 0 },
        costUsd: 0,
        error: (err as Error).message,
      };
    }
  });

  const settled = await Promise.allSettled(reviewTasks);
  const results: ModelReviewResult[] = [];
  const findingsByModel: Array<{ model: string; findings: RawReviewFinding[] }> = [];

  for (const s of settled) {
    if (s.status === "fulfilled") {
      results.push(s.value);
      findingsByModel.push({
        model: s.value.model,
        findings: s.value.findings,
      });
    }
  }

  // 4. Deduplicate and merge findings across all models
  let mergedFindings = dedupeAndMergeFindings(findingsByModel);

  // 5. Verify findings against workspace files if requested
  if (options.verifyFindings !== false) {
    mergedFindings = await verifyReviewFindings(mergedFindings, workspaceRoot);
  }

  // 6. Calculate consensus and verification counts
  const agreementCount = mergedFindings.filter((f) => f.agreed).length;
  const verifiedCount = mergedFindings.filter((f) => f.verified).length;

  return {
    diff,
    baseRef,
    models,
    results,
    mergedFindings,
    agreementCount,
    verifiedCount,
    estimatedCostUsd,
    requiresConfirmation,
    durationMs: Date.now() - startTime,
  };
}
