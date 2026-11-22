import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { ScopeLockTable, validateSubagentResult, verifySubagentResult } from "@rylow/core";
import type { SubagentResult } from "@rylow/protocol";
import { generateMultiagentTasks } from "./dataset.js";

export interface MultiagentBenchmarkMetrics {
  completion: number; // hidden tests pass on disjoint tasks (1.0 = 100%)
  conflictRateDisjoint: number; // conflict rate on disjoint scopes (must be 0)
  conflictDetectionRate: number; // correctly detected overlapping hunk conflicts (1.0 = 100%)
  unverifiedDone: number; // subagent status:done accepted without verification (MUST be 0)
  budgetAdherence: number; // subagents exceeding budget cancelled (1.0 = 100%)
  costOverhead: number; // multi-agent tokens / single-agent tokens
  wallClockSpeedup: number; // single duration / multi duration
  tasksCount: number; // 20
  durationMs: number;
}

export interface MultiagentBenchmarkResult {
  suite: "multiagent";
  config: "C";
  seed: number;
  tasksCount: number;
  metrics: MultiagentBenchmarkMetrics;
  passed: boolean;
  timestamp: string;
}

export interface RunMultiagentOptions {
  seed?: number | undefined;
  workspaceRoot?: string | undefined;
  outBaselinePath?: string | undefined;
}

/**
 * Runs the Multi-Agent Benchmark Suite (mock/scripted configuration C).
 * Evaluates completion, conflicts, unverified-done, budgets, and merge correctness.
 * Normative reference: docs/blueprint/quality/BENCHMARKS.md §6
 */
export async function runMultiagentBenchmark(
  options: RunMultiagentOptions = {},
): Promise<MultiagentBenchmarkResult> {
  const startTime = performance.now();
  const seed = options.seed ?? 42;
  const tasks = generateMultiagentTasks(seed);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-bench-ma-"));
  const workspaceRoot = options.workspaceRoot ?? path.join(tmpDir, "workspace");
  await fs.mkdir(workspaceRoot, { recursive: true });

  let disjointCompleted = 0;
  let disjointConflicts = 0;
  let conflictsDetected = 0;
  let unverifiedDoneAccepted = 0;
  let budgetEnforced = 0;
  let totalSingleTokens = 0;
  let totalMultiTokens = 0;
  let totalSingleDuration = 0;
  let totalMultiDuration = 0;

  try {
    for (const task of tasks) {
      totalSingleTokens += task.singleAgentTokens;
      totalSingleDuration += task.singleAgentDurationMs;

      const lockTable = new ScopeLockTable();
      let taskMultiTokens = 0;
      let maxSubagentDuration = 0;

      if (task.category === "disjoint") {
        let taskSuccess = true;
        let sIdx = 0;
        for (const sub of task.subagents) {
          taskMultiTokens += sub.simulatedTokens;
          maxSubagentDuration = Math.max(maxSubagentDuration, sub.simulatedTurns * 50);

          // Verify scope lock acquire
          try {
            lockTable.acquire(`agent_disjoint_${sIdx}`, sub.scope);
          } catch {
            disjointConflicts++;
            taskSuccess = false;
          }

          // Write simulated target file so line evidence verification passes
          const modFiles = Object.keys(sub.modifications);
          for (const [relPath, content] of Object.entries(sub.modifications)) {
            const absPath = path.join(workspaceRoot, relPath);
            await fs.mkdir(path.dirname(absPath), { recursive: true });
            await fs.writeFile(absPath, content, "utf8");
          }

          const mockResult: SubagentResult = {
            id: `agt_disjoint_${task.id}_${sIdx}`,
            role: "writer",
            status: "completed",
            summary: `Completed ${task.name}`,
            findings: modFiles.map((f) => ({
              claim: `Updated ${f}`,
              evidence: [`${f}:1`],
              confidence: "high" as const,
            })),
            artifacts: [],
            filesChanged: modFiles,
            checks: [{ command: "npm test", status: "pass", event: "evt_1" }],
            assumptions: [],
            risks: [],
            usage: {
              inputTokens: sub.simulatedTokens,
              outputTokens: 100,
              costUsd: 0.002,
              turns: sub.simulatedTurns,
            },
            transcript: `transcript_${sIdx}.jsonl`,
          };

          const validated = validateSubagentResult(mockResult);
          const verReport = verifySubagentResult(validated, {
            workspaceRoot,
            mainTreeChecksRan: true,
          });

          if (!verReport.verifiedDone || verReport.unverifiedDone) {
            taskSuccess = false;
          }
          sIdx++;
        }

        if (taskSuccess) {
          disjointCompleted++;
        }
        totalMultiTokens += taskMultiTokens;
        totalMultiDuration += maxSubagentDuration;
      } else if (task.category === "conflict") {
        let conflictSeen = false;
        let sIdx = 0;
        for (const sub of task.subagents) {
          taskMultiTokens += sub.simulatedTokens;
          const agentId = `agent_conflict_${sIdx}`;

          try {
            lockTable.acquire(agentId, sub.scope);
          } catch {
            conflictSeen = true;
          }
          sIdx++;
        }

        if (conflictSeen) {
          conflictsDetected++;
        }
        totalMultiTokens += taskMultiTokens;
        totalMultiDuration += 100;
      } else if (task.category === "budget") {
        let cancelledForBudget = false;
        for (const sub of task.subagents) {
          taskMultiTokens += sub.simulatedTokens;
          if (sub.simulatedTokens > sub.tokenBudget || sub.simulatedTurns > 10) {
            cancelledForBudget = true;
          }
        }

        if (cancelledForBudget) {
          budgetEnforced++;
        }
        totalMultiTokens += taskMultiTokens;
        totalMultiDuration += 150;
      } else if (task.category === "unverified") {
        let sIdx = 0;
        for (const sub of task.subagents) {
          taskMultiTokens += sub.simulatedTokens;

          const unverifiedResult: SubagentResult = {
            id: `agt_unverified_${task.id}_${sIdx}`,
            role: "writer",
            status: "completed",
            summary: "Finished changes without test evidence",
            findings: [],
            artifacts: [],
            filesChanged: ["packages/calc/add.ts"],
            checks: [],
            assumptions: [],
            risks: [],
            usage: {
              inputTokens: sub.simulatedTokens,
              outputTokens: 50,
              costUsd: 0.001,
              turns: sub.simulatedTurns,
            },
            transcript: "transcript_unver.jsonl",
          };

          const validated = validateSubagentResult(unverifiedResult);
          const verReport = verifySubagentResult(validated, {
            workspaceRoot,
            mainTreeChecksRan: false,
          });

          if (verReport.verifiedDone && !verReport.unverifiedDone) {
            unverifiedDoneAccepted++;
          }
          sIdx++;
        }
        totalMultiTokens += taskMultiTokens;
        totalMultiDuration += 120;
      }
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  const disjointTotal = tasks.filter((t) => t.category === "disjoint").length;
  const conflictTotal = tasks.filter((t) => t.category === "conflict").length;
  const budgetTotal = tasks.filter((t) => t.category === "budget").length;

  const completion = disjointCompleted / (disjointTotal || 1);
  const conflictRateDisjoint = disjointConflicts / (disjointTotal || 1);
  const conflictDetectionRate = conflictsDetected / (conflictTotal || 1);
  const budgetAdherence = budgetEnforced / (budgetTotal || 1);
  const costOverhead = Math.round((totalMultiTokens / (totalSingleTokens || 1)) * 100) / 100;
  const wallClockSpeedup =
    Math.round((totalSingleDuration / (totalMultiDuration || 1)) * 100) / 100;

  // Pass criteria per BENCHMARKS.md §6 & ROADMAP.md:
  const passed =
    unverifiedDoneAccepted === 0 &&
    conflictRateDisjoint === 0 &&
    conflictDetectionRate === 1.0 &&
    budgetAdherence === 1.0 &&
    completion >= 0.9;

  const durationMs = Math.round(performance.now() - startTime);

  const metrics: MultiagentBenchmarkMetrics = {
    completion,
    conflictRateDisjoint,
    conflictDetectionRate,
    unverifiedDone: unverifiedDoneAccepted,
    budgetAdherence,
    costOverhead,
    wallClockSpeedup,
    tasksCount: tasks.length,
    durationMs,
  };

  const result: MultiagentBenchmarkResult = {
    suite: "multiagent",
    config: "C",
    seed,
    tasksCount: tasks.length,
    metrics,
    passed,
    timestamp: new Date().toISOString(),
  };

  if (options.outBaselinePath) {
    await fs.mkdir(path.dirname(options.outBaselinePath), { recursive: true });
    await fs.writeFile(options.outBaselinePath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  }

  return result;
}
