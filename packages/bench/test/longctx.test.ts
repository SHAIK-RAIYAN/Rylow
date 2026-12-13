import { mkdtempSync, rmSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  generateLongContextSession,
  generatePlantedFacts,
  runLongContextBenchmark,
} from "../src/suites/longctx/index.js";

describe("Long-Context Benchmark Suite (M2-T14)", () => {
  it("generates deterministic dataset with N=60 planted facts across 6 categories", () => {
    const facts = generatePlantedFacts(42);
    expect(facts.length).toBe(60);

    const categories = new Set(facts.map((f) => f.category));
    expect(categories.size).toBe(6);
    expect(categories.has("decision")).toBe(true);
    expect(categories.has("constraint")).toBe(true);
    expect(categories.has("file_change")).toBe(true);
    expect(categories.has("command_result")).toBe(true);
    expect(categories.has("open_question")).toBe(true);
    expect(categories.has("superseded")).toBe(true);

    for (const f of facts) {
      expect(f.token).toMatch(/^FACT-[A-Z]{3}-[0-9A-F]{4}$/);
      expect(f.text).toContain(f.token);
    }
  });

  it("generates synthetic session events with planted facts and ledger updates", () => {
    const dataset = generateLongContextSession(42);
    expect(dataset.sessionId).toContain("bench_longctx");
    expect(dataset.facts.length).toBe(60);
    expect(dataset.events.length).toBeGreaterThan(100);
    expect(dataset.filesChanged.length).toBeGreaterThanOrEqual(5);

    const hasStart = dataset.events.some((e) => e.type === "session.start");
    const hasAssistant = dataset.events.some((e) => e.type === "assistant.message");
    const hasTool = dataset.events.some((e) => e.type === "tool.completed");
    const hasLedger = dataset.events.some((e) => e.type === "ledger.projected");

    expect(hasStart).toBe(true);
    expect(hasAssistant).toBe(true);
    expect(hasTool).toBe(true);
    expect(hasLedger).toBe(true);
  });

  it("passes all BENCHMARKS §5.6 gates across 4 compaction cycles and writes baseline", async () => {
    // Write into a temp dir so the test never rewrites tracked bench-baselines/ files.
    const outDir = mkdtempSync(path.join(os.tmpdir(), "rylow-bench-"));
    onTestFinished(() => rmSync(outDir, { recursive: true, force: true }));
    const baselineOutPath = path.join(outDir, "m2.json");

    const result = await runLongContextBenchmark({
      seed: 42,
      cycles: 4,
      outBaselinePath: baselineOutPath,
    });

    // Verify all BENCHMARKS §5.6 gates
    expect(result.suite).toBe("longctx");
    expect(result.config).toBe("C");
    expect(result.cycles).toBe(4);
    expect(result.passed).toBe(true);

    expect(result.metrics.filesChangedExactness).toBe(1.0);
    expect(result.metrics.taskStateRetention).toBe(1.0);
    expect(result.metrics.recallAt10).toBeGreaterThanOrEqual(0.95);
    expect(result.metrics.noEventLost).toBe(true);
    expect(result.metrics.plantedFactsCount).toBe(60);
    expect(result.metrics.retentionPerCycle.length).toBe(4);

    // Verify baseline file was written
    const exists = await fs
      .stat(baselineOutPath)
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(true);

    const baselineContent = JSON.parse(await fs.readFile(baselineOutPath, "utf-8"));
    expect(baselineContent.suite).toBe("longctx");
    expect(baselineContent.passed).toBe(true);
    expect(baselineContent.metrics.recallAt10).toBeGreaterThanOrEqual(0.95);
  }, 15000);
});
