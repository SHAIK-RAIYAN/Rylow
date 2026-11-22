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
 * Resolves the designated model for a given agent role.
 * Normative reference: docs/blueprint/CANONICAL_SPEC.md §3
 */
export function resolveModelForRole(
  role: ModelRole,
  settings: { model?: ModelRoleSettings | undefined } = {},
): string {
  const modelConfig = settings.model ?? { main: "openai/gpt-4o" };

  switch (role) {
    case "main":
      return modelConfig.main;
    case "plan":
      return modelConfig.plan || modelConfig.main;
    case "subagent":
      return modelConfig.subagent || modelConfig.main;
    case "review":
      return modelConfig.review || modelConfig.main;
    case "summarize":
      return modelConfig.summarize || modelConfig.main;
    case "title":
      return modelConfig.title || modelConfig.main;
    default:
      return modelConfig.main;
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
    if (lower.includes(kw)) {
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

/**
 * Evaluates whether a prompt or role warrants a different model suggestion or auto-switch.
 * Normative reference: docs/blueprint/CANONICAL_SPEC.md §3 & SETTINGS.md
 */
export function evaluateRouting(context: RoutingEvaluationContext): RoutingRecommendation {
  const mode = context.mode ?? "suggest";
  const current = context.currentModel;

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
  const available = context.availableModels ?? [];

  // 1. Trivial or Summarization task on an expensive flagship model
  const isExpensiveFlagship =
    current.includes("claude-3-5-sonnet") || current.includes("gpt-4o") || current.includes("o1");

  if (
    (complexity === "trivial" || context.role === "title" || context.role === "summarize") &&
    isExpensiveFlagship
  ) {
    const cheapTarget =
      available.find(
        (m) => m.includes("gemini-2.0-flash") || m.includes("gpt-4o-mini") || m.includes("haiku"),
      ) ?? "google/gemini-2.0-flash";

    if (cheapTarget !== current) {
      return {
        currentModel: current,
        suggestedModel: cheapTarget,
        reason: `Task is ${complexity} (or ${context.role ?? "utility"}); switching to lighter model saves ~80% tokens with near-instant latency.`,
        complexity,
        estimatedCostRatio: 0.2,
        action: "switch",
      };
    }
  }

  // 2. High reasoning requirement on a standard fast model
  const isLightweight =
    current.includes("mini") || current.includes("flash") || current.includes("haiku");

  if (complexity === "reasoning" && isLightweight) {
    const reasoningTarget =
      available.find(
        (m) => m.includes("o1") || m.includes("deepseek-reasoner") || m.includes("sonnet"),
      ) ?? "openai/o1";

    if (reasoningTarget !== current) {
      return {
        currentModel: current,
        suggestedModel: reasoningTarget,
        reason:
          "Prompt requires deep analytical reasoning and invariant verification; recommending high-reasoning model.",
        complexity,
        estimatedCostRatio: 3.5,
        action: "switch",
      };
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
