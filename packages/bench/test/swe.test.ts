import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ALL_TASKS,
  defaultTracesDir,
  EDIT_TASKS,
  modeOfModel,
  runBenchTask,
  runSweSuite,
  SWE_MINI_TASKS,
  summarizeRuns,
  traceFileFor,
  wilson,
} from "../src/index.js";
import { createTestRegistry } from "./helpers/registry.js";

const env = { createRegistry: createTestRegistry };
const here = path.dirname(fileURLToPath(import.meta.url));
const tracesDir = path.resolve(here, "../traces");

describe("offline edit and swe-mini suites (B8)", () => {
  // Maintainers: RYLOW_UPDATE_TRACES=1 rewrites the golden traces from the oracle.
  it.runIf(process.env.RYLOW_UPDATE_TRACES === "1")(
    "records the golden traces from the oracle",
    async () => {
      for (const suite of ["edit", "swe-mini"] as const) {
        const result = await runSweSuite(suite, env, {
          model: "mock/oracle",
          recordDir: tracesDir,
        });
        expect(result.metrics.successRate).toBe(1);
      }
    },
    120_000,
  );

  it("has the planned task counts and a trace for every task", () => {
    expect(SWE_MINI_TASKS.length).toBeGreaterThanOrEqual(5);
    expect(SWE_MINI_TASKS.length).toBeLessThanOrEqual(10);
    expect(EDIT_TASKS.length).toBeGreaterThanOrEqual(5);
    expect(defaultTracesDir()).toBe(tracesDir);
    for (const task of ALL_TASKS) {
      expect(fs.existsSync(traceFileFor(tracesDir, task)), task.id).toBe(true);
    }
  });

  it("the broken repos really fail their check before the fix", async () => {
    const { execFileSync } = await import("node:child_process");
    for (const task of SWE_MINI_TASKS) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-broken-"));
      try {
        for (const [rel, content] of Object.entries(task.files)) {
          fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
          fs.writeFileSync(path.join(dir, rel), content);
        }
        expect(
          () => execFileSync(process.execPath, ["test.js"], { cwd: dir, stdio: "pipe" }),
          task.id,
        ).toThrow();
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("replays the edit suite end to end through the real loop (no network)", async () => {
    const result = await runSweSuite("edit", env, { tracesDir });
    expect(result.tasks.filter((t) => !t.success).map((t) => `${t.task}: ${t.detail}`)).toEqual([]);
    expect(result.passed).toBe(true);
    expect(result.mode).toBe("replay");
    // The recover-from-miss task makes one failing edit on purpose.
    const miss = result.tasks.find((t) => t.task === "edit-recover-from-miss");
    expect(miss?.toolErrors).toBe(1);
  }, 60_000);

  it("replays the swe-mini suite end to end and writes metrics locally", async () => {
    const metricsDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-metrics-"));
    try {
      const result = await runSweSuite("swe-mini", env, { tracesDir, metricsDir });
      expect(result.tasks.filter((t) => !t.success).map((t) => `${t.task}: ${t.detail}`)).toEqual(
        [],
      );
      expect(result.metrics.resolved).toBe(SWE_MINI_TASKS.length);
      expect(result.metrics.costUsd).toBe(0);
      expect(result.metrics.inputTokens).toBeGreaterThan(0);
      expect(result.metrics.loopTrips).toBe(0);
      // Only the first, failing run of the check may count as an error.
      expect(result.metrics.toolErrors).toBeLessThanOrEqual(SWE_MINI_TASKS.length);
      const lines = fs
        .readFileSync(path.join(metricsDir, "bench-swe-mini.jsonl"), "utf-8")
        .trim()
        .split("\n");
      expect(lines).toHaveLength(SWE_MINI_TASKS.length);
      expect(JSON.parse(lines[0] as string).task).toBe(SWE_MINI_TASKS[0]?.id);
    } finally {
      fs.rmSync(metricsDir, { recursive: true, force: true });
    }
  }, 60_000);

  it("fails a task with a readable drift message when the trace no longer matches", async () => {
    const task = SWE_MINI_TASKS[0];
    if (!task) throw new Error("no task");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-drift-"));
    try {
      fs.mkdirSync(path.join(dir, task.suite), { recursive: true });
      // A trace for a different prompt: the first request's task text no longer matches.
      const other = SWE_MINI_TASKS[1];
      if (!other) throw new Error("no task");
      fs.copyFileSync(traceFileFor(tracesDir, task), traceFileFor(dir, task));
      const changed = { ...task, prompt: `${task.prompt} Also be quick.` };
      const run = await runBenchTask(changed, env, { tracesDir: dir });
      expect(run.success).toBe(false);
      expect(run.detail).toContain("Replay drift at turn 1");
      expect(run.detail).toContain("task prompt changed");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("judges success by the final repo, not by the agent's claim", async () => {
    // The oracle of another task edits the wrong files: the verify step must fail it.
    const [a, b] = SWE_MINI_TASKS;
    if (!a || !b) throw new Error("tasks");
    const wrong = { ...a, oracle: b.oracle.slice(-1) };
    const run = await runBenchTask(wrong, env, { model: "mock/oracle" });
    expect(run.success).toBe(false);
    expect(run.status).toBe("done");
  });

  it("maps model refs to modes and summarizes with a Wilson interval", () => {
    expect(modeOfModel(undefined)).toBe("replay");
    expect(modeOfModel("mock/oracle")).toBe("oracle");
    expect(modeOfModel("ollama/qwen3-coder")).toBe("live");
    const w = wilson(8, 10);
    expect(w.low).toBeGreaterThan(0.4);
    expect(w.high).toBeLessThan(1);
    expect(summarizeRuns([]).successRate).toBe(0);
  });
});
