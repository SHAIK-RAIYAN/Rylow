import { mkdtempSync, rmSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { generateMultiagentTasks, runMultiagentBenchmark } from "../src/suites/multiagent/index.js";

describe("Multi-Agent Benchmark Suite (M4-T14)", () => {
  it("generates deterministic dataset of 20 tasks across 4 categories", () => {
    const tasks = generateMultiagentTasks(42);
    expect(tasks.length).toBe(20);

    const disjoint = tasks.filter((t) => t.category === "disjoint");
    const conflict = tasks.filter((t) => t.category === "conflict");
    const budget = tasks.filter((t) => t.category === "budget");
    const unverified = tasks.filter((t) => t.category === "unverified");

    expect(disjoint.length).toBe(10);
    expect(conflict.length).toBe(4);
    expect(budget.length).toBe(3);
    expect(unverified.length).toBe(3);

    for (const t of tasks) {
      expect(t.id).toMatch(/^MA-TASK-\d{2}$/);
      expect(t.subagents.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("passes all BENCHMARKS §6 gates and writes baseline", async () => {
    // Write into a temp dir so the test never rewrites tracked bench-baselines/ files.
    const outDir = mkdtempSync(path.join(os.tmpdir(), "rylow-bench-"));
    onTestFinished(() => rmSync(outDir, { recursive: true, force: true }));
    const baselineOutPath = path.join(outDir, "multiagent.json");

    const result = await runMultiagentBenchmark({
      seed: 42,
      outBaselinePath: baselineOutPath,
    });

    expect(result.suite).toBe("multiagent");
    expect(result.config).toBe("C");
    expect(result.tasksCount).toBe(20);
    expect(result.passed).toBe(true);

    // Normative Gates from BENCHMARKS §6 & ROADMAP:
    expect(result.metrics.unverifiedDone).toBe(0); // MUST be 0
    expect(result.metrics.conflictRateDisjoint).toBe(0); // MUST be 0 on disjoint tasks
    expect(result.metrics.conflictDetectionRate).toBe(1.0); // 100% of conflicts detected
    expect(result.metrics.budgetAdherence).toBe(1.0); // 100% of runaway agents cancelled
    expect(result.metrics.completion).toBe(1.0); // 10/10 disjoint tasks completed
    expect(result.metrics.wallClockSpeedup).toBeGreaterThan(1.0);

    // Verify baseline file was written
    const exists = await fs
      .stat(baselineOutPath)
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(true);

    const baselineContent = JSON.parse(await fs.readFile(baselineOutPath, "utf-8"));
    expect(baselineContent.suite).toBe("multiagent");
    expect(baselineContent.passed).toBe(true);
    expect(baselineContent.metrics.unverifiedDone).toBe(0);
  });
});
