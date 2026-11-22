/**
 * Benchmark Comparative Reporting & Baseline Delta Analysis.
 * Normative reference: docs/blueprint/quality/BENCHMARKS.md §8, §9
 */

export interface MetricDelta {
  metric: string;
  baseline: number | string | boolean;
  current: number | string | boolean;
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
  summary: string;
}

/**
 * Determines whether a given metric's change is an improvement, regression, or neutral.
 */
function evaluateMetricStatus(
  metricName: string,
  baselineVal: number,
  currentVal: number,
): "PASS" | "IMPROVED" | "REGRESSION" | "NEUTRAL" {
  const diff = currentVal - baselineVal;
  if (Math.abs(diff) < 0.0001) {
    return "PASS";
  }

  // Lower is better metrics
  if (
    metricName.includes("duration") ||
    metricName.includes("time") ||
    metricName.includes("cost") ||
    metricName.includes("unverifiedDone") ||
    metricName.includes("conflictRate")
  ) {
    return diff < 0 ? "IMPROVED" : "REGRESSION";
  }

  // Higher is better metrics (recall, exactness, retention, completion, speedup)
  return diff > 0 ? "IMPROVED" : "REGRESSION";
}

/**
 * Compares two benchmark result objects (e.g. baseline and current run).
 */
export function compareBenchmarkResults(
  baseline: Record<string, unknown>,
  current: Record<string, unknown>,
  baselineName = "baseline",
  currentName = "current",
): BenchmarkComparisonResult {
  const suite = (current.suite as string) || (baseline.suite as string) || "unknown";
  const baselineMetrics = (baseline.metrics as Record<string, unknown>) || baseline;
  const currentMetrics = (current.metrics as Record<string, unknown>) || current;

  const allKeys = Array.from(
    new Set([...Object.keys(baselineMetrics), ...Object.keys(currentMetrics)]),
  );

  const deltas: MetricDelta[] = [];
  let hasRegressions = false;

  for (const key of allKeys) {
    const baseVal = baselineMetrics[key];
    const currVal = currentMetrics[key];

    if (typeof baseVal === "number" && typeof currVal === "number") {
      const diff = currVal - baseVal;
      const pct = baseVal !== 0 ? (diff / baseVal) * 100 : undefined;
      const status = evaluateMetricStatus(key, baseVal, currVal);
      if (status === "REGRESSION") {
        hasRegressions = true;
      }

      deltas.push({
        metric: key,
        baseline: baseVal,
        current: currVal,
        delta: Number(diff.toFixed(4)),
        deltaPercent: pct !== undefined ? Number(pct.toFixed(1)) : undefined,
        status,
      });
    } else if (baseVal !== undefined && currVal !== undefined) {
      const matches = baseVal === currVal;
      deltas.push({
        metric: key,
        baseline: baseVal as string | boolean,
        current: currVal as string | boolean,
        status: matches ? "PASS" : "REGRESSION",
      });
      if (!matches) {
        hasRegressions = true;
      }
    }
  }

  const improvedCount = deltas.filter((d) => d.status === "IMPROVED").length;
  const regressionCount = deltas.filter((d) => d.status === "REGRESSION").length;
  const passCount = deltas.filter((d) => d.status === "PASS").length;

  const summary = `Benchmark Comparison for suite '${suite}': ${passCount} unchanged, ${improvedCount} improved, ${regressionCount} regressions.`;

  return {
    suite,
    baselineName,
    currentName,
    deltas,
    hasRegressions,
    summary,
  };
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
          : "✓ PASS";

    lines.push(`| ${d.metric} | ${d.baseline} | ${d.current} | ${deltaStr} | ${badge} |`);
  }

  lines.push("");
  lines.push(`**Summary:** ${comparison.summary}`);

  return lines.join("\n");
}
