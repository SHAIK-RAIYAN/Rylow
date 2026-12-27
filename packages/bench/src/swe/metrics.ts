import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** One task run. Written locally only; nothing here is sent anywhere. */
export interface RunMetrics {
  suite: string;
  task: string;
  model: string;
  mode: "replay" | "oracle" | "live";
  /** Decided by verifying the final repo, never by what the agent said. */
  success: boolean;
  status: string;
  turns: number;
  wallMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** null when the provider reported no price and the model is not known to be free. */
  costUsd: number | null;
  toolCalls: number;
  toolErrors: number;
  approvalPrompts: number;
  /** Times the doom-loop guard warned or blocked. */
  loopTrips: number;
  /** Why it failed, in one line (verify output, replay drift, agent error). */
  detail?: string | undefined;
  timestamp: string;
}

export interface SuiteSummary {
  total: number;
  resolved: number;
  successRate: number;
  /** 95% Wilson score interval for the success rate. */
  successLow: number;
  successHigh: number;
  wallMsMedian: number;
  wallMsP90: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number | null;
  toolCalls: number;
  toolErrors: number;
  approvalPrompts: number;
  loopTrips: number;
}

/** Wilson score interval; stays inside [0, 1] and is honest for small n. */
export function wilson(successes: number, n: number, z = 1.96): { low: number; high: number } {
  if (n === 0) return { low: 0, high: 1 };
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
}

export function percentile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

const round = (n: number, digits = 4) => Number(n.toFixed(digits));

export function summarizeRuns(runs: RunMetrics[]): SuiteSummary {
  const resolved = runs.filter((r) => r.success).length;
  const interval = wilson(resolved, runs.length);
  const sum = (pick: (r: RunMetrics) => number) => runs.reduce((a, r) => a + pick(r), 0);
  const costs = runs.map((r) => r.costUsd);
  return {
    total: runs.length,
    resolved,
    successRate: runs.length === 0 ? 0 : round(resolved / runs.length),
    successLow: round(interval.low),
    successHigh: round(interval.high),
    wallMsMedian: Math.round(
      percentile(
        runs.map((r) => r.wallMs),
        0.5,
      ),
    ),
    wallMsP90: Math.round(
      percentile(
        runs.map((r) => r.wallMs),
        0.9,
      ),
    ),
    turns: sum((r) => r.turns),
    inputTokens: sum((r) => r.inputTokens),
    outputTokens: sum((r) => r.outputTokens),
    cacheReadTokens: sum((r) => r.cacheReadTokens),
    costUsd: costs.some((c) => c === null)
      ? null
      : round(
          sum((r) => r.costUsd ?? 0),
          6,
        ),
    toolCalls: sum((r) => r.toolCalls),
    toolErrors: sum((r) => r.toolErrors),
    approvalPrompts: sum((r) => r.approvalPrompts),
    loopTrips: sum((r) => r.loopTrips),
  };
}

/** `$RYLOW_HOME/metrics`, else `~/.rylow/metrics`. */
export function defaultMetricsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.RYLOW_HOME || path.join(os.homedir(), ".rylow"), "metrics");
}

/** Appends one JSON line per run to `<dir>/bench-<suite>.jsonl`. Returns the file. */
export function appendMetrics(dir: string, suite: string, runs: RunMetrics[]): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `bench-${suite}.jsonl`);
  fs.appendFileSync(file, runs.map((r) => `${JSON.stringify(r)}\n`).join(""), "utf-8");
  return file;
}

export function readMetrics(file: string): RunMetrics[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf-8")
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as RunMetrics);
}

/**
 * Significance rule for stochastic runs: a drop only counts when it is at least two tasks AND
 * the current success rate falls below the baseline's Wilson interval.
 */
export function isSignificantDrop(
  baseline: Pick<SuiteSummary, "resolved" | "total" | "successLow">,
  current: Pick<SuiteSummary, "resolved" | "total" | "successRate">,
): boolean {
  const dropped = baseline.resolved / Math.max(1, baseline.total) - current.successRate;
  const tasksLost = Math.round(dropped * current.total);
  return tasksLost >= 2 && current.successRate < baseline.successLow;
}
