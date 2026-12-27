/**
 * Benchmark Comparative Reporting & Baseline Delta Analysis.
 * Normative reference: docs/blueprint/quality/BENCHMARKS.md §8, §9
 */

export type MetricValue = number | string | boolean | null;

export interface MetricDelta {
  metric: string;
  baseline: MetricValue;
  current: MetricValue;
  delta?: number | undefined;
  deltaPercent?: number | undefined;
  status: "PASS" | "IMPROVED" | "REGRESSION" | "NEUTRAL";
}

export interface BenchmarkComparisonResult {
  suite: string;
  baselineName: string;
  currentName: string;
  deltas: MetricDelta[];
  hasRegressions: boolean;
  /** Reasons the comparison itself is not trustworthy (empty baseline, other suite). */
  problems: string[];
  summary: string;
}

export interface CompareOptions {
  /** Relative noise band for metrics without their own entry. Default 0.1 (10%). */
  defaultTolerance?: number | undefined;
  /** Relative noise band per metric name (full dotted name or last segment). */
  tolerances?: Record<string, number> | undefined;
}

/** Identity or environment fields: shown, never gated. */
const INFORMATIONAL =
  /(^|\.)(timestamp|platform|seed|node|nodeVersion|sha|commit|model|date|runId)$/i;
/** Wall-clock fields: a slower run is only NEUTRAL (never fails the gate), a faster one IMPROVED. */
const TIMING = /(duration|elapsed|wall|latency|(^|\.)time|ms$)/i;
const LOWER_IS_BETTER =
  /(duration|elapsed|wall|latency|time|cost|token|unverifiedDone|conflictRate|error|trip|loop|turns|toolCalls)/i;

/** Noise bands by metric when the caller gives none: tool calls vary more than token counts. */
const BUILT_IN_TOLERANCES: Record<string, number> = { toolCalls: 0.15 };

/** Wall-clock noise is larger than counter noise. */
const DEFAULT_TIMING_TOLERANCE = 0.25;

function flatten(value: unknown, prefix: string, out: Map<string, MetricValue>): void {
  if (value === null || value === undefined) return;
  if (typeof value === "number") {
    if (Number.isFinite(value)) out.set(prefix, value);
    return;
  }
  if (typeof value === "boolean" || typeof value === "string") {
    out.set(prefix, value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => {
      flatten(v, `${prefix}[${i}]`, out);
    });
    return;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    // A PerfMetric ({measured, budget, ...}) is one metric: its measured value.
    if (typeof obj.measured === "number") {
      flatten(obj.measured, prefix, out);
      return;
    }
    for (const [k, v] of Object.entries(obj)) {
      flatten(v, prefix ? `${prefix}.${k}` : k, out);
    }
  }
}

function flattenMetrics(source: Record<string, unknown>): Map<string, MetricValue> {
  const raw = (source.metrics as Record<string, unknown> | undefined) ?? source;
  const out = new Map<string, MetricValue>();
  flatten(raw, "", out);
  return out;
}

function toleranceFor(metric: string, options: CompareOptions): number {
  const last = metric.split(".").pop() ?? metric;
  const own =
    options.tolerances?.[metric] ?? options.tolerances?.[last] ?? BUILT_IN_TOLERANCES[last];
  if (own !== undefined) return own;
  if (TIMING.test(metric)) {
    return Math.max(options.defaultTolerance ?? 0.1, DEFAULT_TIMING_TOLERANCE);
  }
  return options.defaultTolerance ?? 0.1;
}

function evaluateNumber(
  metric: string,
  base: number,
  curr: number,
  options: CompareOptions,
): MetricDelta["status"] {
  const diff = curr - base;
  const scale = Math.max(Math.abs(base), Math.abs(curr));
  const withinBand = scale === 0 || Math.abs(diff) / scale <= toleranceFor(metric, options);
  // A move off an exact-zero counter (unverifiedDone 0 to 2) is real, not noise.
  const offZero = base === 0 && diff !== 0 && !TIMING.test(metric) && scale >= 1;
  if (withinBand && !offZero) return "PASS";
  const better = LOWER_IS_BETTER.test(metric) ? diff < 0 : diff > 0;
  if (better) return "IMPROVED";
  return TIMING.test(metric) ? "NEUTRAL" : "REGRESSION";
}

/**
 * Compares two benchmark result objects (e.g. baseline and current run).
 * Numbers use relative noise bands, booleans are true-is-good, strings and
 * identity fields are informational, and a metric that vanished is a regression.
 */
export function compareBenchmarkResults(
  baseline: Record<string, unknown>,
  current: Record<string, unknown>,
  baselineName = "baseline",
  currentName = "current",
  options: CompareOptions = {},
): BenchmarkComparisonResult {
  const baseSuite = typeof baseline.suite === "string" ? baseline.suite : undefined;
  const currSuite = typeof current.suite === "string" ? current.suite : undefined;
  const suite = currSuite || baseSuite || "unknown";
  const baseMetrics = flattenMetrics(baseline);
  const currMetrics = flattenMetrics(current);

  const problems: string[] = [];
  if (baseMetrics.size === 0) {
    problems.push("The baseline has no metrics (missing or empty file).");
  }
  if (baseSuite && currSuite && baseSuite !== currSuite) {
    problems.push(`The baseline is for suite '${baseSuite}' but this run is '${currSuite}'.`);
  }

  const deltas: MetricDelta[] = [];
  const keys = [...new Set([...baseMetrics.keys(), ...currMetrics.keys()])];
  for (const key of keys) {
    const baseVal = baseMetrics.get(key);
    const currVal = currMetrics.get(key);

    if (baseVal === undefined || currVal === undefined) {
      deltas.push({
        metric: key,
        baseline: baseVal ?? null,
        current: currVal ?? null,
        status: baseVal !== undefined ? "REGRESSION" : "NEUTRAL",
      });
      continue;
    }
    if (typeof baseVal === "number" && typeof currVal === "number") {
      const diff = currVal - baseVal;
      const pct = baseVal !== 0 ? (diff / baseVal) * 100 : undefined;
      const informational = INFORMATIONAL.test(key);
      let status: MetricDelta["status"] = informational
        ? "NEUTRAL"
        : evaluateNumber(key, baseVal, currVal, options);
      if (informational && diff === 0) status = "PASS";
      deltas.push({
        metric: key,
        baseline: baseVal,
        current: currVal,
        delta: Number(diff.toFixed(4)),
        deltaPercent: pct !== undefined ? Number(pct.toFixed(1)) : undefined,
        status,
      });
      continue;
    }
    if (typeof baseVal === "boolean" && typeof currVal === "boolean") {
      const status = baseVal === currVal ? "PASS" : currVal ? "IMPROVED" : "REGRESSION";
      deltas.push({ metric: key, baseline: baseVal, current: currVal, status });
      continue;
    }
    deltas.push({
      metric: key,
      baseline: baseVal,
      current: currVal,
      status: baseVal === currVal ? "PASS" : "NEUTRAL",
    });
  }

  const count = (s: MetricDelta["status"]) => deltas.filter((d) => d.status === s).length;
  const regressionCount = count("REGRESSION");
  const hasRegressions = regressionCount > 0 || problems.length > 0;
  const summary =
    `Benchmark Comparison for suite '${suite}': ${count("PASS")} unchanged, ` +
    `${count("IMPROVED")} improved, ${regressionCount} regressions.` +
    (problems.length > 0 ? ` Problems: ${problems.join(" ")}` : "");

  return { suite, baselineName, currentName, deltas, hasRegressions, problems, summary };
}

/**
 * Formats a BenchmarkComparisonResult into human-readable Markdown.
 */
export function formatComparisonReport(comparison: BenchmarkComparisonResult): string {
  const lines: string[] = [];

  lines.push(`# rylow bench comparison: ${comparison.currentName} vs ${comparison.baselineName}`);
  lines.push("");
  lines.push(
    `**Suite:** \`${comparison.suite}\` | **Status:** ${comparison.hasRegressions ? "⚠ REGRESSIONS DETECTED" : "✓ ALL CRITICAL CHECKS PASSED"}`,
  );
  lines.push("");
  lines.push("| Metric | Baseline | Current | Delta | Status |");
  lines.push("|---|---|---|---|---|");

  for (const d of comparison.deltas) {
    let deltaStr = "—";
    if (d.delta !== undefined) {
      const sign = d.delta > 0 ? "+" : "";
      const pctStr = d.deltaPercent !== undefined ? ` (${sign}${d.deltaPercent}%)` : "";
      deltaStr = `${sign}${d.delta}${pctStr}`;
    }

    const badge =
      d.status === "REGRESSION"
        ? "❌ REGRESSION"
        : d.status === "IMPROVED"
          ? "🚀 IMPROVED"
          : d.status === "NEUTRAL"
            ? "· NOTE"
            : "✓ PASS";

    lines.push(`| ${d.metric} | ${d.baseline} | ${d.current} | ${deltaStr} | ${badge} |`);
  }

  for (const problem of comparison.problems) lines.push(`\n> ${problem}`);
  lines.push("");
  lines.push(`**Summary:** ${comparison.summary}`);

  return lines.join("\n");
}
