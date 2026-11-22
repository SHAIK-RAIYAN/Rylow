import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  compareBenchmarkResults,
  evaluateCostGuard,
  formatComparisonReport,
  runLongContextBenchmark,
  runMultiagentBenchmark,
  runPerfBenchmark,
} from "@rylow/bench";
import type { ParsedArgs } from "../args.js";
import type { CliIO } from "../cli.js";

const SUITES_CATALOG = [
  {
    id: "longctx",
    name: "Long-Context & Compaction Retention",
    defaultCost: "$0 (mock/scripted)",
    paidCost: "≈ $0.45 / run",
    description:
      "Measures planted fact recall@10 and task ledger retention across ≥4 compaction cycles.",
  },
  {
    id: "multiagent",
    name: "Multi-Agent Orchestration & Worktree Isolation",
    defaultCost: "$0 (mock/scripted)",
    paidCost: "≈ $0.65 / run",
    description:
      "Evaluates subagent task completion, worktree merge conflict detection, and unverified-done gate.",
  },
  {
    id: "edit",
    name: "Edit File & Patch Application Correctness",
    defaultCost: "$0",
    paidCost: "≈ $0.25 / run",
    description: "Corpus of multi-file edits, contiguous chunks, and patch rollbacks.",
  },
  {
    id: "recovery",
    name: "Verification & Recovery Loop",
    defaultCost: "$0 (mock/scripted)",
    paidCost: "≈ $0.35 / run",
    description: "Tests self-correction when test/lint verification fails.",
  },
  {
    id: "startup",
    name: "CLI Cold & Warm Startup Time",
    defaultCost: "$0",
    paidCost: "$0",
    description: "Spawns rylow --version 30x and reports p50/p95 latency to first frame.",
  },
  {
    id: "render",
    name: "Terminal UI Render Differential Budget",
    defaultCost: "$0",
    paidCost: "$0",
    description: "Differential renderer streaming throughput, bytes/token, resize storm.",
  },
  {
    id: "memory",
    name: "Memory Footprint & Leak Gradient",
    defaultCost: "$0",
    paidCost: "$0",
    description: "Samples RSS/heap across 10,000 session events to detect memory leaks.",
  },
];

/**
 * Handles `rylow bench [suite] [options]` CLI command.
 * Normative reference: docs/blueprint/quality/BENCHMARKS.md §1, §8, §9
 */
export async function runBenchCommand(parsed: ParsedArgs, io: CliIO = {}): Promise<number> {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;

  const suiteArg = parsed.positionals[0] || (parsed.flags.suite as string) || "ci";
  const allowPaid = Boolean(parsed.flags["allow-paid"]);
  const maxCostUsd = parsed.flags["max-cost"] ? Number(parsed.flags["max-cost"]) : 1.0;
  const modelRef = (parsed.flags.model as string) || "mock/scripted";
  const seed = parsed.flags.seed ? Number(parsed.flags.seed) : 42;
  const comparePath = parsed.flags.compare as string | undefined;
  const baselinePath = parsed.flags.baseline as string | undefined;
  const outPath = parsed.flags.out as string | undefined;
  const jsonMode = Boolean(parsed.flags.json);

  // 1. Subcommand: list
  if (suiteArg === "list") {
    stdout.write("Available Rylow Benchmark Suites:\n\n");
    for (const s of SUITES_CATALOG) {
      stdout.write(`- ${s.id.padEnd(14)} ${s.name}\n`);
      stdout.write(`  Default Cost:  ${s.defaultCost}\n`);
      stdout.write(`  Paid Model:    ${s.paidCost}\n`);
      stdout.write(`  Description:   ${s.description}\n\n`);
    }
    stdout.write(
      "Note: Paid models require explicit '--allow-paid'. Enforce cost limits with '--max-cost <usd>'.\n",
    );
    return 0;
  }

  // 2. Direct comparison between two result files: rylow bench --compare <result.json> [--baseline <baseline.json>]
  if (comparePath) {
    try {
      const compareRaw = await fs.readFile(comparePath, "utf-8");
      const compareJson = JSON.parse(compareRaw);

      let baselineJson: Record<string, unknown> = {};
      if (baselinePath) {
        const baseRaw = await fs.readFile(baselinePath, "utf-8");
        baselineJson = JSON.parse(baseRaw);
      } else {
        // Fallback default baseline in bench-baselines/ if available
        const defaultBase = path.join(
          process.cwd(),
          "bench-baselines",
          `${compareJson.suite || "m2"}.json`,
        );
        try {
          const baseRaw = await fs.readFile(defaultBase, "utf-8");
          baselineJson = JSON.parse(baseRaw);
        } catch {
          baselineJson = {};
        }
      }

      const comparison = compareBenchmarkResults(
        baselineJson,
        compareJson,
        baselinePath ? path.basename(baselinePath) : "baseline",
        path.basename(comparePath),
      );

      if (jsonMode) {
        stdout.write(`${JSON.stringify(comparison, null, 2)}\n`);
      } else {
        stdout.write(`${formatComparisonReport(comparison)}\n`);
      }

      return comparison.hasRegressions ? 1 : 0;
    } catch (err) {
      stderr.write(`Failed to compare benchmark results: ${(err as Error).message}\n`);
      return 1;
    }
  }

  // 3. Enforce Cost Guard for real/paid models
  const guard = evaluateCostGuard({
    modelRef,
    suite: suiteArg,
    allowPaid,
    maxCostUsd,
    runs: parsed.flags.runs ? Number(parsed.flags.runs) : 1,
  });

  if (!guard.allowed) {
    stderr.write(`Cost Guard Refusal: ${guard.reason}\n`);
    return 1;
  }

  // 4. Execute Suite
  let result: Record<string, unknown>;
  const activeSuite = suiteArg === "ci" ? "longctx" : suiteArg;

  try {
    if (activeSuite === "longctx") {
      result = (await runLongContextBenchmark({
        seed,
        cycles: 4,
      })) as unknown as Record<string, unknown>;
    } else if (activeSuite === "multiagent") {
      result = (await runMultiagentBenchmark({
        seed,
      })) as unknown as Record<string, unknown>;
    } else if (
      activeSuite === "perf" ||
      activeSuite === "startup" ||
      activeSuite === "render" ||
      activeSuite === "memory"
    ) {
      result = (await runPerfBenchmark()) as unknown as Record<string, unknown>;
    } else {
      stderr.write(
        `Suite '${suiteArg}' is not recognized or not runnable directly in this command.\nRun 'rylow bench list' for available suites.\n`,
      );
      return 1;
    }

    // Save to --out if requested
    if (outPath) {
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      await fs.writeFile(outPath, JSON.stringify(result, null, 2), "utf-8");
    }

    // Compare with baseline if --baseline passed
    if (baselinePath) {
      try {
        const baseRaw = await fs.readFile(baselinePath, "utf-8");
        const baseJson = JSON.parse(baseRaw);
        const comparison = compareBenchmarkResults(
          baseJson,
          result,
          path.basename(baselinePath),
          "current-run",
        );

        if (jsonMode) {
          stdout.write(`${JSON.stringify({ result, comparison }, null, 2)}\n`);
        } else {
          stdout.write(`${formatComparisonReport(comparison)}\n`);
        }
        return comparison.hasRegressions ? 1 : 0;
      } catch (err) {
        stderr.write(`Warning: Failed to compare with baseline: ${(err as Error).message}\n`);
      }
    }

    // Normal output
    if (jsonMode) {
      stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      stdout.write(`=== Rylow Benchmark: ${activeSuite} ===\n`);
      stdout.write(`Passed:   ${result.passed ? "✓ YES" : "❌ NO"}\n`);
      stdout.write(`Metrics:  ${JSON.stringify(result.metrics, null, 2)}\n`);
    }

    return result.passed ? 0 : 1;
  } catch (err) {
    stderr.write(`Benchmark run failed: ${(err as Error).message}\n`);
    return 1;
  }
}
