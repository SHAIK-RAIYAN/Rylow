import type { ModelInfo } from "@rylow/protocol";
import type { ProtocolFamily, Usage } from "./types.js";

export interface UsageRecord {
  agent: string;
  role: string;
  modelRef: string;
  requestId?: string | undefined;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number | undefined;
  cacheReadTokens?: number | undefined;
  cacheWriteTokens?: number | undefined;
  costUsd: number | null;
  costSource: "catalog" | "provider-reported" | "unknown" | "free";
  latencyMs: number;
  ttftMs: number;
  estimated: boolean;
  timestamp: string;
  stalePrice?: boolean | undefined;
}

export interface BudgetConfig {
  maxCostUsd?: number | null | undefined;
  sessionMaxCostUsd?: number | null | undefined;
  maxTurns?: number | undefined;
  maxTokens?: number | undefined;
  maxWallClockMs?: number | undefined;
  subagentShare?: number | undefined;
  confirmAboveUsd?: number | undefined;
  hostedApisEnabled?: boolean | undefined;
}

export interface BudgetStatus {
  usedCostUsd: number;
  maxCostUsd: number | null;
  costPercent: number | null;
  usedTokens: number;
  maxTokens: number;
  tokensPercent: number;
  usedTurns: number;
  maxTurns: number;
  turnsPercent: number;
  elapsedMs: number;
  maxWallClockMs: number;
  isWarning: boolean;
  isExceeded: boolean;
  exceededMetric?: "tokens" | "cost" | "turns" | "wallclock" | undefined;
}

export type BudgetEvent =
  | {
      type: "budget.warning";
      data: {
        metric: "tokens" | "cost" | "turns" | "wallclock";
        used: number;
        limit: number;
        percent: number;
      };
    }
  | {
      type: "budget.exceeded";
      data: {
        metric: "tokens" | "cost" | "turns" | "wallclock";
        used: number;
        limit: number;
      };
    };

/**
 * Calculates token cost according to MODEL_CATALOG.md §2 and ROUTING_AND_BUDGETS.md §5.
 * Applies scheduled price changes, tiered rates, cache pricing, and staleness checks.
 */
export function calculateTokenCost(
  model: ModelInfo | undefined,
  tokens: {
    input: number;
    output: number;
    cacheRead?: number | undefined;
    cacheWrite?: number | undefined;
  },
  options?: {
    referenceDate?: Date | undefined;
    reportedCost?: number | null | undefined;
  },
): {
  costUsd: number | null;
  costSource: "catalog" | "provider-reported" | "unknown" | "free";
  stalePrice?: boolean | undefined;
} {
  // 1. Provider reported cost takes highest precedence
  if (options?.reportedCost !== undefined && options?.reportedCost !== null) {
    return {
      costUsd: options.reportedCost,
      costSource: "provider-reported",
    };
  }

  if (!model) {
    return { costUsd: null, costSource: "unknown" };
  }

  // 2. Local runtimes and offline models are strictly $0
  const localProviders = new Set(["ollama", "llamacpp", "vllm", "lmstudio", "mock"]);
  if (localProviders.has(model.provider ?? "")) {
    return { costUsd: 0, costSource: "free" };
  }

  // 3. Free tier with no explicit pricing
  if (model.freeTier?.available && !model.pricing) {
    return { costUsd: 0, costSource: "free" };
  }

  if (!model.pricing) {
    return { costUsd: null, costSource: "unknown" };
  }

  const refDate = options?.referenceDate ?? new Date();

  // Check scheduled changes
  let effectiveInputPerM = model.pricing.inputPerM;
  let effectiveOutputPerM = model.pricing.outputPerM;

  if (model.pricing.scheduledChanges) {
    for (const change of model.pricing.scheduledChanges) {
      const effDate = new Date(change.effective);
      if (refDate.getTime() >= effDate.getTime()) {
        if (change.inputPerM !== undefined) {
          effectiveInputPerM = change.inputPerM;
        }
        if (change.outputPerM !== undefined) {
          effectiveOutputPerM = change.outputPerM;
        }
      }
    }
  }

  // If price is null / unknown
  if (effectiveInputPerM === null || effectiveOutputPerM === null) {
    if (model.freeTier?.available) {
      return { costUsd: 0, costSource: "free" };
    }
    return { costUsd: null, costSource: "unknown" };
  }

  // Long-context tiers re-price the WHOLE request once the prompt (input +
  // cache reads + cache writes) exceeds the threshold: Anthropic ("a request
  // whose prompt is over 100,000 tokens pays higher prices", Haiku 5.5),
  // OpenAI (>272K), xAI (>=200K) and Alibaba document it this way. The
  // highest tier whose threshold is exceeded applies.
  const cacheRead = tokens.cacheRead ?? 0;
  const promptTokens = tokens.input + cacheRead + (tokens.cacheWrite ?? 0);
  let cachedRate =
    model.pricing.cachedInputPerM !== undefined && model.pricing.cachedInputPerM !== null
      ? model.pricing.cachedInputPerM
      : effectiveInputPerM;
  const tier = [...(model.pricing.tiers ?? [])]
    .sort((a, b) => b.aboveInputTokens - a.aboveInputTokens)
    .find((t) => promptTokens > t.aboveInputTokens);
  if (tier) {
    // A tier without its own cached rate keeps the base cached/input ratio.
    cachedRate =
      tier.cachedInputPerM ??
      (effectiveInputPerM > 0 ? (cachedRate * tier.inputPerM) / effectiveInputPerM : cachedRate);
    effectiveInputPerM = tier.inputPerM;
    effectiveOutputPerM = tier.outputPerM;
  }

  const inputCost = (tokens.input * effectiveInputPerM) / 1_000_000;
  const outputCost = (tokens.output * effectiveOutputPerM) / 1_000_000;
  const cachedInputCost = (cacheRead * cachedRate) / 1_000_000;

  // Cache write pricing
  let cacheWriteCost = 0;
  const cacheWrite = tokens.cacheWrite ?? 0;
  if (cacheWrite > 0 && model.pricing.cacheWritePerM) {
    cacheWriteCost = (cacheWrite * model.pricing.cacheWritePerM) / 1_000_000;
  }

  const totalCost = inputCost + outputCost + cachedInputCost + cacheWriteCost;
  const rounded = Math.round(totalCost * 1_000_000) / 1_000_000;

  // Price staleness check (45 days)
  let stalePrice = false;
  if (model.pricing.asOf) {
    const asOfTime = new Date(model.pricing.asOf).getTime();
    if (refDate.getTime() - asOfTime > 45 * 24 * 60 * 60 * 1000) {
      stalePrice = true;
    }
  }

  return {
    costUsd: rounded,
    costSource: "catalog",
    stalePrice,
  };
}

/**
 * UsageMeter manages session-wide and run-wide usage accumulation,
 * token accounting, and budget enforcement.
 */
export class UsageMeter {
  private records: UsageRecord[] = [];
  private startTime: number;
  private warnedMetrics = new Set<string>();
  private exceededMetrics = new Set<string>();
  private budget: BudgetConfig;

  constructor(budget?: BudgetConfig) {
    this.startTime = Date.now();
    this.budget = {
      maxCostUsd: budget?.maxCostUsd ?? 2.0,
      sessionMaxCostUsd: budget?.sessionMaxCostUsd ?? 10.0,
      maxTurns: budget?.maxTurns ?? 80,
      maxTokens: budget?.maxTokens ?? 5_000_000,
      maxWallClockMs: budget?.maxWallClockMs ?? 3_600_000,
      subagentShare: budget?.subagentShare ?? 0.2,
      confirmAboveUsd: budget?.confirmAboveUsd ?? 0.5,
      hostedApisEnabled: budget?.hostedApisEnabled ?? true,
    };
  }

  /**
   * Records a single request usage event and checks budget boundaries.
   */
  record(record: UsageRecord): BudgetEvent[] {
    this.records.push(record);
    return this.checkBudgets();
  }

  getRecords(): UsageRecord[] {
    return [...this.records];
  }

  /**
   * Pre-flight budget check: verifies if projected token costs will exceed the remaining budget.
   */
  checkPreflight(
    model: ModelInfo | undefined,
    projected: { input: number; maxOutput: number },
  ): {
    allowed: boolean;
    estimatedCost: number | null;
    reason?: string | undefined;
  } {
    const costCalc = calculateTokenCost(model, {
      input: projected.input,
      output: projected.maxOutput,
    });

    const status = this.getStatus();
    if (this.budget.maxCostUsd !== null && this.budget.maxCostUsd !== undefined) {
      const remainingCost = this.budget.maxCostUsd - status.usedCostUsd;
      if (costCalc.costUsd !== null && costCalc.costUsd > remainingCost && remainingCost > 0) {
        return {
          allowed: false,
          estimatedCost: costCalc.costUsd,
          reason: `Pre-flight estimated cost of $${costCalc.costUsd.toFixed(4)} exceeds remaining budget of $${remainingCost.toFixed(4)}`,
        };
      }
    }

    // Token limit check if cost is unknown
    if (costCalc.costUsd === null) {
      const maxTokens = this.budget.maxTokens ?? 5_000_000;
      const remainingTokens = maxTokens - status.usedTokens;
      const projectedTokens = projected.input + projected.maxOutput;
      if (projectedTokens > remainingTokens && remainingTokens > 0) {
        return {
          allowed: false,
          estimatedCost: null,
          reason: `Pre-flight estimated tokens of ${projectedTokens} exceeds remaining token budget of ${remainingTokens}`,
        };
      }
    }

    return {
      allowed: true,
      estimatedCost: costCalc.costUsd,
    };
  }

  /**
   * Calculates overall status across cost, tokens, turns, and wall-clock time.
   */
  getStatus(): BudgetStatus {
    let usedCostUsd = 0;
    let usedTokens = 0;

    for (const r of this.records) {
      if (r.costUsd !== null) {
        usedCostUsd += r.costUsd;
      }
      usedTokens +=
        r.inputTokens + r.outputTokens + (r.cacheReadTokens ?? 0) + (r.cacheWriteTokens ?? 0);
    }

    usedCostUsd = Math.round(usedCostUsd * 1_000_000) / 1_000_000;
    const usedTurns = this.records.length;
    const elapsedMs = Date.now() - this.startTime;

    const maxCost = this.budget.maxCostUsd ?? null;
    const maxTokens = this.budget.maxTokens ?? 5_000_000;
    const maxTurns = this.budget.maxTurns ?? 80;
    const maxWallClockMs = this.budget.maxWallClockMs ?? 3_600_000;

    const costPercent = maxCost ? Math.min(100, (usedCostUsd / maxCost) * 100) : null;
    const tokensPercent = Math.min(100, (usedTokens / maxTokens) * 100);
    const turnsPercent = Math.min(100, (usedTurns / maxTurns) * 100);

    let isExceeded = false;
    let exceededMetric: BudgetStatus["exceededMetric"];

    if (maxCost && usedCostUsd >= maxCost) {
      isExceeded = true;
      exceededMetric = "cost";
    } else if (usedTurns >= maxTurns) {
      isExceeded = true;
      exceededMetric = "turns";
    } else if (usedTokens >= maxTokens) {
      isExceeded = true;
      exceededMetric = "tokens";
    } else if (elapsedMs >= maxWallClockMs) {
      isExceeded = true;
      exceededMetric = "wallclock";
    }

    const isWarning =
      !isExceeded &&
      ((costPercent !== null && costPercent >= 80) ||
        tokensPercent >= 80 ||
        turnsPercent >= 80 ||
        elapsedMs >= maxWallClockMs * 0.8);

    return {
      usedCostUsd,
      maxCostUsd: maxCost,
      costPercent,
      usedTokens,
      maxTokens,
      tokensPercent,
      usedTurns,
      maxTurns,
      turnsPercent,
      elapsedMs,
      maxWallClockMs,
      isWarning,
      isExceeded,
      exceededMetric,
    };
  }

  /**
   * Checks current limits and produces warning / exceeded events.
   */
  checkBudgets(): BudgetEvent[] {
    const events: BudgetEvent[] = [];
    const status = this.getStatus();

    // Check Cost
    if (this.budget.maxCostUsd) {
      const costPercent = (status.usedCostUsd / this.budget.maxCostUsd) * 100;
      if (status.usedCostUsd >= this.budget.maxCostUsd) {
        if (!this.exceededMetrics.has("cost")) {
          this.exceededMetrics.add("cost");
          events.push({
            type: "budget.exceeded",
            data: {
              metric: "cost",
              used: status.usedCostUsd,
              limit: this.budget.maxCostUsd,
            },
          });
        }
      } else if (costPercent >= 80) {
        if (!this.warnedMetrics.has("cost")) {
          this.warnedMetrics.add("cost");
          events.push({
            type: "budget.warning",
            data: {
              metric: "cost",
              used: status.usedCostUsd,
              limit: this.budget.maxCostUsd,
              percent: Math.round(costPercent),
            },
          });
        }
      }
    }

    // Check Turns
    const maxTurns = this.budget.maxTurns ?? 80;
    const turnsPercent = (status.usedTurns / maxTurns) * 100;
    if (status.usedTurns >= maxTurns) {
      if (!this.exceededMetrics.has("turns")) {
        this.exceededMetrics.add("turns");
        events.push({
          type: "budget.exceeded",
          data: {
            metric: "turns",
            used: status.usedTurns,
            limit: maxTurns,
          },
        });
      }
    } else if (turnsPercent >= 80) {
      if (!this.warnedMetrics.has("turns")) {
        this.warnedMetrics.add("turns");
        events.push({
          type: "budget.warning",
          data: {
            metric: "turns",
            used: status.usedTurns,
            limit: maxTurns,
            percent: Math.round(turnsPercent),
          },
        });
      }
    }

    // Check Tokens
    const maxTokens = this.budget.maxTokens ?? 5_000_000;
    const tokensPercent = (status.usedTokens / maxTokens) * 100;
    if (status.usedTokens >= maxTokens) {
      if (!this.exceededMetrics.has("tokens")) {
        this.exceededMetrics.add("tokens");
        events.push({
          type: "budget.exceeded",
          data: {
            metric: "tokens",
            used: status.usedTokens,
            limit: maxTokens,
          },
        });
      }
    } else if (tokensPercent >= 80) {
      if (!this.warnedMetrics.has("tokens")) {
        this.warnedMetrics.add("tokens");
        events.push({
          type: "budget.warning",
          data: {
            metric: "tokens",
            used: status.usedTokens,
            limit: maxTokens,
            percent: Math.round(tokensPercent),
          },
        });
      }
    }

    return events;
  }

  /**
   * Formats /cost summary output for terminal displays.
   */
  formatCostSummary(): string {
    const status = this.getStatus();
    const lines: string[] = [];

    lines.push("Rylow Session Usage & Cost Summary");
    lines.push("=".repeat(60));

    // Per-model breakdown
    const modelMap = new Map<
      string,
      {
        inTokens: number;
        outTokens: number;
        cacheRead: number;
        cacheWrite: number;
        reasoning: number;
        cost: number | null;
        count: number;
        stale: boolean;
      }
    >();

    for (const r of this.records) {
      let entry = modelMap.get(r.modelRef);
      if (!entry) {
        entry = {
          inTokens: 0,
          outTokens: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          cost: r.costUsd !== null ? 0 : null,
          count: 0,
          stale: false,
        };
        modelMap.set(r.modelRef, entry);
      }
      entry.inTokens += r.inputTokens;
      entry.outTokens += r.outputTokens;
      entry.cacheRead += r.cacheReadTokens ?? 0;
      entry.cacheWrite += r.cacheWriteTokens ?? 0;
      entry.reasoning += r.reasoningTokens ?? 0;
      if (r.costUsd !== null && entry.cost !== null) {
        entry.cost += r.costUsd;
      } else if (r.costUsd === null) {
        entry.cost = null;
      }
      entry.count++;
      if (r.stalePrice) entry.stale = true;
    }

    lines.push(
      `${"Model".padEnd(30)} ${"Requests".padEnd(10)} ${"Tokens".padEnd(12)} ${"Cost (USD)"}`,
    );
    lines.push("-".repeat(60));

    for (const [modelRef, data] of modelMap.entries()) {
      const totalTokens = data.inTokens + data.outTokens + data.cacheRead + data.cacheWrite;
      const costStr =
        data.cost !== null
          ? data.cost === 0
            ? "free"
            : `$${data.cost.toFixed(4)}${data.stale ? " (stale price)" : ""}`
          : "unknown";

      lines.push(
        `${modelRef.padEnd(30)} ${String(data.count).padEnd(10)} ${String(totalTokens).padEnd(12)} ${costStr}`,
      );
    }

    lines.push("");
    lines.push("Totals:");
    lines.push(`  Turns:           ${status.usedTurns} / ${status.maxTurns}`);
    lines.push(`  Total Tokens:    ${status.usedTokens.toLocaleString("en-US")}`);
    lines.push(
      `  Total Cost:      ${status.usedCostUsd > 0 ? `$${status.usedCostUsd.toFixed(4)}` : "free"} / ${status.maxCostUsd ? `$${status.maxCostUsd.toFixed(2)}` : "unlimited"}`,
    );

    const totalInput = Array.from(modelMap.values()).reduce((sum, m) => sum + m.inTokens, 0);
    const totalCache = Array.from(modelMap.values()).reduce((sum, m) => sum + m.cacheRead, 0);
    if (totalInput + totalCache > 0) {
      const hitRate = Math.round((totalCache / (totalInput + totalCache)) * 100);
      lines.push(`  Cache Hit Rate:  ${hitRate}%`);
    }

    if (status.isExceeded) {
      lines.push(`\n[!] Budget exceeded: ${status.exceededMetric}`);
    } else if (status.isWarning) {
      lines.push("\n[!] Warning: approaching budget limits (>= 80%)");
    }

    return lines.join("\n");
  }
}

/**
 * Prices one `usage` event. Codecs already normalize usage so `inputTokens` is the
 * uncached input (see `Usage`); cache reads and writes are priced at their own rates.
 * Gemini output already includes thought tokens (the codec adds them). `family` is
 * kept for callers and no longer changes the result.
 * Returns costUsd undefined when the model has no pricing (the status line
 * then shows "$?" instead of a misleading $0.00).
 */
export function priceUsage(
  model: ModelInfo | undefined,
  usage: Usage,
  family: ProtocolFamily | undefined,
  options?: { referenceDate?: Date | undefined },
): {
  costUsd: number | undefined;
  costSource: "catalog" | "provider-reported" | "unknown" | "free";
} {
  if (usage.costUsd !== undefined) {
    return { costUsd: usage.costUsd, costSource: usage.costSource ?? "provider-reported" };
  }
  const cacheRead = usage.cacheReadTokens ?? 0;
  void family;
  // 1 hour cache writes cost 2x the input rate; the rest of the writes use the catalog write rate.
  const write1h = Math.min(usage.cacheWrite1hTokens ?? 0, usage.cacheWriteTokens ?? 0);
  const result = calculateTokenCost(
    model,
    {
      input: usage.inputTokens,
      output: usage.outputTokens,
      cacheRead,
      cacheWrite: (usage.cacheWriteTokens ?? 0) - write1h,
    },
    { referenceDate: options?.referenceDate },
  );
  const inputRate = model?.pricing?.inputPerM;
  const extra1h =
    write1h > 0 && typeof inputRate === "number" ? (write1h * 2 * inputRate) / 1e6 : 0;
  return {
    costUsd: result.costUsd === null ? undefined : result.costUsd + extra1h,
    costSource: result.costSource,
  };
}
