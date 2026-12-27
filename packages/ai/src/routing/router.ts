import type { ModelCatalog } from "../catalog/catalog.js";
import { defaultCatalogModel } from "./fallback.js";
import type {
  ModelRole,
  RoutingEvaluationContext,
  RoutingRecommendation,
  RoutingTaskComplexity,
} from "./types.js";

export interface ModelRoleSettings {
  main: string;
  plan?: string | undefined;
  subagent?: string | undefined;
  review?: string | undefined;
  summarize?: string | undefined;
  title?: string | undefined;
}

/**
 * Resolves the designated model for a given agent role. When no main model is
 * configured the catalog's recommended model is used; with neither it throws
 * instead of guessing an id.
 * Normative reference: docs/blueprint/CANONICAL_SPEC.md §3
 */
export function resolveModelForRole(
  role: ModelRole,
  settings: { model?: ModelRoleSettings | undefined } = {},
  catalog?: ModelCatalog | undefined,
): string {
  const configured = settings.model;
  const main = configured?.main || (catalog ? defaultCatalogModel(catalog) : undefined);
  if (!main) {
    throw new Error(
      "MODEL_UNRESOLVED: no main model is configured and no catalog was given to pick a default from.",
    );
  }

  switch (role) {
    case "plan":
      return configured?.plan || main;
    case "subagent":
      return configured?.subagent || main;
    case "review":
      return configured?.review || main;
    case "summarize":
      return configured?.summarize || main;
    case "title":
      return configured?.title || main;
    default:
      return main;
  }
}

const REASONING_KEYWORDS = [
  "prove",
  "proof",
  "concurrency",
  "race condition",
  "deadlock",
  "memory leak",
  "formal verification",
  "algorithm complexity",
  "big-o",
  "crypto",
  "invariant",
];

const CODE_ACTION_KEYWORDS = [
  "implement",
  "refactor",
  "rewrite",
  "architecture",
  "test suite",
  "benchmark",
  "monorepo",
  "scaffold",
];

export function classifyTaskComplexity(prompt: string): RoutingTaskComplexity {
  const lower = prompt.toLowerCase();

  for (const kw of REASONING_KEYWORDS) {
    // Whole words only: "improve" must not match "prove".
    if (new RegExp(`(^|[^a-z])${kw}([^a-z]|$)`).test(lower)) {
      return "reasoning";
    }
  }

  for (const kw of CODE_ACTION_KEYWORDS) {
    if (lower.includes(kw)) {
      return "complex";
    }
  }

  const wordCount = prompt.trim().split(/\s+/).length;
  if (
    wordCount < 12 &&
    !lower.includes("code") &&
    !lower.includes("error") &&
    !lower.includes("fix") &&
    !lower.includes("bug") &&
    !lower.includes("test")
  ) {
    return "trivial";
  }

  return "standard";
}

/** Name parts that mark a provider's small, fast tier. */
// Whole name parts: "gemini" must not count as "mini".
const LIGHT_TIER = /(^|[^a-z])(mini|flash|haiku|lite|nano|small)([^a-z]|$)/i;

/** Output price per million tokens from the catalog, when it knows it. */
function outputPrice(ref: string, catalog: ModelCatalog | undefined): number | undefined {
  const price = catalog?.getModel(ref)?.pricing?.outputPerM;
  return typeof price === "number" && price > 0 ? price : undefined;
}

/** A model must be this many times cheaper (or dearer) before routing suggests a switch. */
const PRICE_GAP = 3;

/**
 * Evaluates whether a prompt or role warrants a different model suggestion or auto-switch.
 * Candidates come from `availableModels`; prices from the catalog. No model id is hard-coded:
 * with no usable price or name signal the current model is kept.
 * Normative reference: docs/blueprint/CANONICAL_SPEC.md §3 & SETTINGS.md
 */
export function evaluateRouting(context: RoutingEvaluationContext): RoutingRecommendation {
  const mode = context.mode ?? "suggest";
  const current = context.currentModel;
  const catalog = context.catalog;

  if (mode === "off") {
    return {
      currentModel: current,
      suggestedModel: current,
      reason: "Routing is disabled in settings.",
      complexity: "standard",
      action: "keep",
    };
  }

  const complexity = classifyTaskComplexity(context.prompt);
  const candidates = (context.availableModels ?? []).filter((m) => m !== current);
  const currentPrice = outputPrice(current, catalog);
  const priced = candidates
    .map((ref) => ({ ref, price: outputPrice(ref, catalog) }))
    .filter((c): c is { ref: string; price: number } => c.price !== undefined);

  // 1. Trivial or summarization task on an expensive model: suggest a clearly cheaper one
  if (complexity === "trivial" || context.role === "title" || context.role === "summarize") {
    let target: { ref: string; ratio: number } | undefined;
    if (currentPrice !== undefined && priced.length > 0) {
      const cheapest = priced.reduce((a, b) => (b.price < a.price ? b : a));
      if (cheapest.price * PRICE_GAP <= currentPrice) {
        target = { ref: cheapest.ref, ratio: cheapest.price / currentPrice };
      }
    } else if (!LIGHT_TIER.test(current)) {
      const light = candidates.find((m) => LIGHT_TIER.test(m));
      if (light) target = { ref: light, ratio: 0.2 };
    }
    if (target) {
      return {
        currentModel: current,
        suggestedModel: target.ref,
        reason: `Task is ${complexity} (or ${context.role ?? "utility"}); a lighter model costs about ${Math.round(target.ratio * 100)}% as much with lower latency.`,
        complexity,
        estimatedCostRatio: target.ratio,
        action: "switch",
      };
    }
  }

  // 2. High reasoning requirement on a small model: suggest a clearly stronger (dearer) one
  if (complexity === "reasoning") {
    const currentIsLight =
      LIGHT_TIER.test(current) ||
      (currentPrice !== undefined && priced.some((c) => c.price >= currentPrice * PRICE_GAP));
    if (currentIsLight && priced.length > 0) {
      const strongest = priced.reduce((a, b) => (b.price > a.price ? b : a));
      if (currentPrice === undefined || strongest.price >= currentPrice * PRICE_GAP) {
        return {
          currentModel: current,
          suggestedModel: strongest.ref,
          reason:
            "Prompt requires deep analytical reasoning and invariant verification; recommending a stronger model.",
          complexity,
          ...(currentPrice !== undefined
            ? { estimatedCostRatio: strongest.price / currentPrice }
            : {}),
          action: "switch",
        };
      }
    }
  }

  return {
    currentModel: current,
    suggestedModel: current,
    reason: `Current model '${current}' is optimal for ${complexity} task complexity.`,
    complexity,
    estimatedCostRatio: 1.0,
    action: "keep",
  };
}
