import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { RylowEvent, SubagentResult } from "@rylow/protocol";
import { createFixture } from "@rylow/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Orchestrator } from "../../src/orchestrator/orchestrator.js";
import { CheckpointManager } from "../../src/session/checkpoints.js";

describe("Integration Scenario 11: Subagent Worktree Merge, Conflict Abort & Review Verification (M4-T05 / MA-7)", () => {
  let tmpBaseDir: string;

  beforeEach(async () => {
    tmpBaseDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-scenario-11-base-"));
  });

  afterEach(async () => {
    await fs.rm(tmpBaseDir, { recursive: true, force: true }).catch(() => {});
  });

  it("Scenario 11.1: clean 3-way merge applies worktree diff to main tree and re-runs verification checks", async () => {
    const fixture = createFixture("scenario-11-clean", { git: true });
    const root = fixture.root;

    try {
      // 1. Setup workspace files and initial commit
      await fs.mkdir(path.join(root, "src"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "math.ts"),
        "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
        "utf8",
      );
      execFileSync("git", ["add", "-A"], { cwd: root, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init math.ts", "--no-gpg-sign"], {
        cwd: root,
        stdio: "ignore",
      });

      const events: RylowEvent[] = [];
      const checkpointsDir = path.join(tmpBaseDir, "checkpoints.git");
      const checkpointManager = new CheckpointManager({
        workspaceRoot: root,
        checkpointsDir,
      });

      const orchestrator = new Orchestrator({
        workspaceRoot: root,
        // These scenarios exercise the manual mergeSubagent path.
        settings: { autoMerge: false },
        checkpointManager,
        sessionStore: {
          append: async (event: RylowEvent) => {
            events.push(event);
          },
        } as unknown as Parameters<typeof Orchestrator.prototype.constructor>[0]["sessionStore"],
        runnerFn: async (node, ctx) => {
          // Inside the worktree, subagent adds multiply function to src/math.ts
          const mathPath = path.join(ctx.cwd, "src", "math.ts");
          const existing = await fs.readFile(mathPath, "utf8");
          const updated = `${existing}\nexport function multiply(a: number, b: number): number {\n  return a * b;\n}\n`;
          await fs.writeFile(mathPath, updated, "utf8");

          return {
            id: node.id,
            role: node.spec.role,
            status: "completed",
            summary: "Added multiply function in src/math.ts",
            findings: [
              {
                claim: "Added multiply function implementation",
                confidence: "high",
                evidence: ["src/math.ts:5"],
              },
            ],
            artifacts: [],
            filesChanged: ["src/math.ts"],
            checks: [{ name: "unit_test", status: "pass", durationMs: 25 }],
            assumptions: [],
            risks: [],
            usage: { inputTokens: 250, outputTokens: 80, costUsd: 0.002, turns: 2 },
            transcript: "events.jsonl",
          };
        },
      });

      // 2. Delegate to writer subagent with worktree isolation
      const delegateResults = await orchestrator.delegate({
        mode: "wait",
        agents: [
          {
            id: "agt_writer_clean",
            role: "implement",
            task: "Implement multiply function",
            scope: { write: true, files: ["src/**"], worktree: true },
          },
        ],
      });

      expect(delegateResults.length).toBe(1);
      const subagentResult = delegateResults[0] as SubagentResult;
      expect(subagentResult.status).toBe("completed");

      // Verify the main workspace root remains UNTOUCHED before merge!
      const mainMathBeforeMerge = await fs.readFile(path.join(root, "src", "math.ts"), "utf8");
      expect(mainMathBeforeMerge).not.toContain("multiply");

      // 3. Main agent executes mergeSubagent with verification checks
      let checkRunCount = 0;
      const mergeRes = await orchestrator.mergeSubagent({
        subagentId: "agt_writer_clean",
        runChecks: true,
        checkRunner: async (cwd) => {
          checkRunCount++;
          // Verify that cwd is main workspace root
          expect(path.resolve(cwd)).toBe(path.resolve(root));
          return { ok: true, summary: "All unit tests pass in main workspace" };
        },
      });

      // 4. Validate merge result and post-merge verification
      expect(mergeRes.success).toBe(true);
      expect(mergeRes.conflict).toBe(false);
      expect(mergeRes.aborted).toBe(false);
      expect(mergeRes.restoredFromCheckpoint).toBe(false);
      expect(mergeRes.checksRan).toBe(true);
      expect(mergeRes.checksPassed).toBe(true);
      expect(checkRunCount).toBe(1);
      expect(mergeRes.filesChanged.some((f) => f.includes("src/math.ts"))).toBe(true);
      expect(mergeRes.checkpointId).toBeDefined();

      // Main agent verification hook validates subagent claims against real main tree
      expect(mergeRes.verification).toBeDefined();
      expect(mergeRes.verification?.verifiedDone).toBe(true);
      expect(mergeRes.verification?.unverifiedDone).toBe(false);

      // Verify that main workspace disk file now contains multiply function
      const mainMathAfterMerge = await fs.readFile(path.join(root, "src", "math.ts"), "utf8");
      expect(mainMathAfterMerge).toContain("export function multiply");

      // Verify agent.merged event was emitted
      const mergedEvent = events.find((e) => e.type === "agent.merged");
      expect(mergedEvent).toBeDefined();
      expect((mergedEvent?.data as Record<string, unknown>)?.checksPassed).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });

  it("Scenario 11.2 (MA-7): clean abort restores main tree untouched when merge conflict is detected", async () => {
    const fixture = createFixture("scenario-11-conflict", { git: true });
    const root = fixture.root;

    try {
      // 1. Initial file commit
      await fs.mkdir(path.join(root, "src"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "calc.ts"),
        "// line 1: base calculator\nexport const VERSION = '1.0.0';\n",
        "utf8",
      );
      execFileSync("git", ["add", "-A"], { cwd: root, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init calc.ts", "--no-gpg-sign"], {
        cwd: root,
        stdio: "ignore",
      });

      const events: RylowEvent[] = [];
      const checkpointsDir = path.join(tmpBaseDir, "checkpoints-conflict.git");
      const checkpointManager = new CheckpointManager({
        workspaceRoot: root,
        checkpointsDir,
      });

      const orchestrator = new Orchestrator({
        workspaceRoot: root,
        // These scenarios exercise the manual mergeSubagent path.
        settings: { autoMerge: false },
        checkpointManager,
        sessionStore: {
          append: async (event: RylowEvent) => {
            events.push(event);
          },
        } as unknown as Parameters<typeof Orchestrator.prototype.constructor>[0]["sessionStore"],
        runnerFn: async (_node, ctx) => {
          // Inside the worktree, subagent modifies VERSION to 2.0.0-subagent
          await fs.writeFile(
            path.join(ctx.cwd, "src", "calc.ts"),
            "// line 1: base calculator\nexport const VERSION = '2.0.0-subagent';\n",
            "utf8",
          );

          return {
            id: "agt_writer_conflict",
            role: "implement",
            status: "completed",
            summary: "Updated VERSION in calc.ts",
            findings: [],
            artifacts: [],
            filesChanged: ["src/calc.ts"],
            checks: [],
            assumptions: [],
            risks: [],
            usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.001, turns: 1 },
            transcript: "events.jsonl",
          };
        },
      });

      // 2. Subagent executes in worktree
      await orchestrator.delegate({
        mode: "wait",
        agents: [
          {
            id: "agt_writer_conflict",
            role: "implement",
            task: "Update VERSION",
            scope: { write: true, files: ["src/**"], worktree: true },
          },
        ],
      });

      // 3. Concurrently, main agent makes conflicting edits in the main working tree!
      const conflictingMainContent =
        "// line 1: base calculator\nexport const VERSION = '3.0.0-main-conflict';\n";
      await fs.writeFile(path.join(root, "src", "calc.ts"), conflictingMainContent, "utf8");

      // 4. Attempt mergeSubagent -> must detect conflict and cleanly abort!
      const mergeRes = await orchestrator.mergeSubagent({
        subagentId: "agt_writer_conflict",
        runChecks: true,
      });

      // 5. Verify clean abort and restoration
      expect(mergeRes.success).toBe(false);
      expect(mergeRes.conflict).toBe(true);
      expect(mergeRes.aborted).toBe(true);
      expect(mergeRes.restoredFromCheckpoint).toBe(true);
      expect(mergeRes.error).toContain("POLICY_DENIED: Merge conflict detected");
      expect(mergeRes.conflictDetails).toBeDefined();

      // Main tree MUST remain clean and untouched, preserving main agent's working file without corruption!
      const mainCalcAfterAbort = await fs.readFile(path.join(root, "src", "calc.ts"), "utf8");
      expect(mainCalcAfterAbort).toBe(conflictingMainContent);
      expect(mainCalcAfterAbort).not.toContain("<<<<<<<");
      expect(mainCalcAfterAbort).not.toContain(">>>>>>>");

      // Verify agent.merge_conflict event was emitted
      const conflictEvent = events.find((e) => e.type === "agent.merge_conflict");
      expect(conflictEvent).toBeDefined();
      expect((conflictEvent?.data as Record<string, unknown>)?.agentId).toBe("agt_writer_conflict");
    } finally {
      fixture.cleanup();
    }
  });

  it("Scenario 11.3: enforces unverified-done = 0 when post-merge main-tree checks fail", async () => {
    const fixture = createFixture("scenario-11-broken-check", { git: true });
    const root = fixture.root;

    try {
      await fs.mkdir(path.join(root, "src"), { recursive: true });
      await fs.writeFile(
        path.join(root, "src", "feature.ts"),
        "export const feature = 'v1';\n",
        "utf8",
      );
      execFileSync("git", ["add", "-A"], { cwd: root, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init feature.ts", "--no-gpg-sign"], {
        cwd: root,
        stdio: "ignore",
      });

      const orchestrator = new Orchestrator({
        workspaceRoot: root,
        runnerFn: async (node, ctx) => {
          await fs.writeFile(
            path.join(ctx.cwd, "src", "feature.ts"),
            "export const feature = 'v2-with-bug';\n",
            "utf8",
          );

          return {
            id: node.id,
            role: node.spec.role,
            status: "completed",
            summary: "Feature v2 implemented",
            findings: [
              {
                claim: "Updated feature version",
                confidence: "high",
                evidence: ["src/feature.ts:1"],
              },
            ],
            artifacts: [],
            filesChanged: ["src/feature.ts"],
            checks: [{ name: "unit_test", status: "pass", durationMs: 10 }],
            assumptions: [],
            risks: [],
            usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.001, turns: 1 },
            transcript: "events.jsonl",
          };
        },
      });

      await orchestrator.delegate({
        mode: "wait",
        agents: [
          {
            id: "agt_broken_check",
            role: "implement",
            task: "Implement feature v2",
            scope: { write: true, files: ["src/**"], worktree: true },
          },
        ],
      });

      // Merge into main tree, but main-tree tests FAIL!
      const mergeRes = await orchestrator.mergeSubagent({
        subagentId: "agt_broken_check",
        runChecks: true,
        checkRunner: async () => ({
          ok: false,
          summary: "FAIL: src/feature.test.ts - syntax error in v2-with-bug",
        }),
      });

      // Merge reports failure because checks failed in main tree
      expect(mergeRes.success).toBe(false);
      expect(mergeRes.checksRan).toBe(true);
      expect(mergeRes.checksPassed).toBe(false);
      expect(mergeRes.checkSummary).toContain("FAIL: src/feature.test.ts");

      // Crucial acceptance criterion: unverified-done = 0
      // Because mainTreeChecksRan is false, verifiedDone MUST be false and unverifiedDone MUST be true!
      expect(mergeRes.verification?.verifiedDone).toBe(false);
      expect(mergeRes.verification?.unverifiedDone).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });
});
