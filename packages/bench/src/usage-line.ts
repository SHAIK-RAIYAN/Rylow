/**
 * Data and text for the one-line usage summary shown after a turn:
 *
 *   1.2k in · 340 out · 62% cached · $0.004 · 3.2s
 *
 * Pure functions over plain numbers or session events. The UI picks where to draw it.
 */

export interface TurnUsageInput {
  /** Fresh (uncached) prompt tokens. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number | undefined;
  cacheWriteTokens?: number | undefined;
  /** null/undefined: the provider reported no price. */
  costUsd?: number | null | undefined;
  /** The model costs nothing (local or free tier): the line says "free". */
  free?: boolean | undefined;
  wallMs?: number | undefined;
}

export interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  /** All prompt tokens: fresh + cache reads + cache writes. */
  promptTokens: number;
  /** Share of prompt tokens served from cache, 0 to 100 (whole percent). */
  cachedPercent: number;
  costUsd: number | null;
  free: boolean;
  wallMs: number | null;
}

export function turnUsage(input: TurnUsageInput): TurnUsage {
  const cacheRead = input.cacheReadTokens ?? 0;
  const prompt = input.inputTokens + cacheRead + (input.cacheWriteTokens ?? 0);
  const free = input.free === true;
  return {
    inputTokens: input.inputTokens,
    outputTokens: input.outputTokens,
    promptTokens: prompt,
    cachedPercent: prompt > 0 ? Math.round((cacheRead / prompt) * 100) : 0,
    costUsd: free ? 0 : (input.costUsd ?? null),
    free,
    wallMs: input.wallMs ?? null,
  };
}

function compact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1)}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

function money(usd: number): string {
  if (usd === 0) return "$0";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

function seconds(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}m${String(total % 60).padStart(2, "0")}s`;
}

/** "1.2k in · 340 out · 62% cached · $0.004 · 3.2s". Parts with no data are left out. */
export function formatTurnUsageLine(usage: TurnUsage): string {
  const parts = [`${compact(usage.promptTokens)} in`, `${compact(usage.outputTokens)} out`];
  if (usage.cachedPercent > 0) parts.push(`${usage.cachedPercent}% cached`);
  if (usage.free) parts.push("free");
  else if (usage.costUsd !== null) parts.push(money(usage.costUsd));
  if (usage.wallMs !== null) parts.push(seconds(usage.wallMs));
  return parts.join(" · ");
}

/** Minimal event shape: matches RylowEvent without importing it. */
export interface UsageEventLike {
  type: string;
  ts?: string | undefined;
  data?: unknown;
}

interface UsageData {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  costSource?: string;
}

/**
 * Totals the `usage.recorded` events of one turn (or one run). Wall time is first to last
 * event timestamp unless `wallMs` is given. Cost is unknown (null) when any request had none,
 * unless the model is `free`.
 */
export function turnUsageFromEvents(
  events: readonly UsageEventLike[],
  options: { free?: boolean | undefined; wallMs?: number | undefined } = {},
): TurnUsage {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let cost = 0;
  let unknownCost = false;
  let requests = 0;
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (const e of events) {
    const t = e.ts ? Date.parse(e.ts) : Number.NaN;
    if (Number.isFinite(t)) {
      first = Math.min(first, t);
      last = Math.max(last, t);
    }
    if (e.type !== "usage.recorded") continue;
    const d = (e.data ?? {}) as UsageData;
    requests++;
    input += d.inputTokens ?? 0;
    output += d.outputTokens ?? 0;
    cacheRead += d.cachedInputTokens ?? 0;
    cacheWrite += d.cacheWriteTokens ?? 0;
    if (d.costUsd === undefined || d.costSource === "unknown") unknownCost = true;
    else cost += d.costUsd;
  }
  const wallMs = options.wallMs ?? (last > first ? last - first : undefined);
  return turnUsage({
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    costUsd: requests > 0 && !unknownCost ? cost : null,
    free: options.free,
    wallMs,
  });
}
