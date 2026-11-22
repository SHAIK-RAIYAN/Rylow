import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createFixture } from "@rylow/testkit";
import { describe, expect, it } from "vitest";
import { Orchestrator } from "../src/orchestrator/orchestrator.js";
import {
  doPatternsOverlap,
  isFileInScope,
  ScopeLockTable,
} from "../src/orchestrator/scope-lock.js";
import { WorktreeManager } from "../src/orchestrator/worktree.js";

describe("Scope Lock & Worktree Writers (M4-T04)", () => {
  describe("Pattern Overlap & Scope Verification", () => {
    it("detects exact matches, universal wildcards, and directory subtree overlaps", () => {
      // 1. Exact matches
      expect(doPatternsOverlap("src/auth.ts", "src/auth.ts")).toBe(true);
      expect(doPatternsOverlap("packages/core/**", "packages/core/**")).toBe(true);

      // 2. Universal wildcards
      expect(doPatternsOverlap("**", "src/index.ts")).toBe(true);
      expect(doPatternsOverlap("*", "packages/**")).toBe(true);
      expect(doPatternsOverlap("**/*", "README.md")).toBe(true);

      // 3. Subtree / prefix overlaps
      expect(doPatternsOverlap("src/**", "src/components/**")).toBe(true);
      expect(doPatternsOverlap("src/**", "src/auth.ts")).toBe(true);
      expect(doPatternsOverlap("src/components/**", "src/**")).toBe(true);
      expect(doPatternsOverlap("src/*", "src/index.ts")).toBe(true);

      // 4. Extension wildcards
      expect(doPatternsOverlap("*.ts", "src/app.ts")).toBe(true);
      expect(doPatternsOverlap("**/*.ts", "packages/core/src/index.ts")).toBe(true);

      // 5. Non-overlapping disjoint scopes
      expect(doPatternsOverlap("src/a.ts", "src/b.ts")).toBe(false);
      expect(doPatternsOverlap("packages/core/**", "packages/cli/**")).toBe(false);
      expect(doPatternsOverlap("docs/**", "src/**")).toBe(false);
      expect(doPatternsOverlap("web/client/**", "web/server/**")).toBe(false);
    });

    it("verifies concrete file paths within declared scopes", () => {
      const scope = ["src/auth/**", "src/config.ts", "*.md"];

      expect(isFileInScope(scope, "src/auth/token.ts")).toBe(true);
      expect(isFileInScope(scope, "src/auth/jwt/verify.ts")).toBe(true);
      expect(isFileInScope(scope, "src/config.ts")).toBe(true);
      expect(isFileInScope(scope, "README.md")).toBe(true);

      expect(isFileInScope(scope, "src/server.ts")).toBe(false);
      expect(isFileInScope(scope, "packages/cli/src/index.ts")).toBe(false);
      expect(isFileInScope(scope, "secret.key")).toBe(false);
    });

    it("acquires, detects conflicts, and releases locks via ScopeLockTable", () => {
      const lockTable = new ScopeLockTable();

      // Acquire initial lock
      lockTable.acquire("agt_writer_1", ["src/auth/**"]);
      expect(lockTable.getHeldLocks().length).toBe(1);

      // Same agent re-acquiring does not conflict with self
      expect(lockTable.findConflict("agt_writer_1", ["src/auth/**"])).toBeNull();

      // Conflicting request by another agent
      const conflict = lockTable.findConflict("agt_writer_2", ["src/auth/token.ts"]);
      expect(conflict).not.toBeNull();
      expect(conflict?.agentId).toBe("agt_writer_1");
      expect(conflict?.pattern).toBe("src/auth/token.ts");

      // Attempting acquire throws POLICY_DENIED
      expect(() => {
        lockTable.acquire("agt_writer_2", ["src/auth/token.ts"]);
      }).toThrow(/POLICY_DENIED: Conflicting write scopes/);

      // Non-conflicting acquire succeeds
      lockTable.acquire("agt_writer_3", ["src/billing/**"]);
      expect(lockTable.getHeldLocks().length).toBe(2);

      // Release first agent locks
      lockTable.release("agt_writer_1");
      expect(lockTable.findConflict("agt_writer_2", ["src/auth/token.ts"])).toBeNull();

      // Now agt_writer_2 can acquire
      lockTable.acquire("agt_writer_2", ["src/auth/token.ts"]);
      expect(lockTable.getHeldLocks().length).toBe(2);
    });
  });

  describe("Orchestrator Scope Conflict Enforcement (MA-6)", () => {
    it("MA-6: rejects second writer when two subagents declare overlapping write scopes", async () => {
      const orchestrator = new Orchestrator({
        settings: { allowWritersWithoutWorktree: true },
      });

      // 1. Two writers in the same delegate call with overlapping scopes
      await expect(
        orchestrator.delegate({
          mode: "wait",
          agents: [
            {
              role: "implement",
              task: "Implement user authentication",
              scope: { write: true, files: ["src/auth/**"] },
            },
            {
              role: "implement",
              task: "Implement login endpoint",
              scope: { write: true, files: ["src/auth/login.ts"] },
            },
          ],
        }),
      ).rejects.toThrow(/POLICY_DENIED: Conflicting write scopes detected/);
    });

    it("rejects writer subagents with empty scope.files", async () => {
      const orchestrator = new Orchestrator();

      await expect(
        orchestrator.delegate({
          mode: "wait",
          agents: [
            {
              role: "implement",
              task: "Implement database layer",
              scope: { write: true, files: [] },
            },
          ],
        }),
      ).rejects.toThrow(
        /Writer subagent 'implement' must declare at least one file pattern in scope.files/,
      );
    });

    it("allows multiple writers with non-overlapping file scopes", async () => {
      const orchestrator = new Orchestrator({
        settings: { allowWritersWithoutWorktree: true },
        runnerFn: async (node) => ({
          id: node.id,
          role: node.spec.role,
          status: "completed",
          summary: `Done for ${node.spec.role}`,
          findings: [],
          artifacts: [],
          filesChanged: [],
          checks: [],
          assumptions: [],
          risks: [],
          usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.001, turns: 1 },
          transcript: "events.jsonl",
        }),
      });

      const results = await orchestrator.delegate({
        mode: "wait",
        agents: [
          {
            role: "implement",
            task: "Implement frontend UI",
            scope: { write: true, files: ["packages/web/**"] },
          },
          {
            role: "implement",
            task: "Implement backend API",
            scope: { write: true, files: ["packages/api/**"] },
          },
        ],
      });

      expect(Array.isArray(results)).toBe(true);
      expect(results.length).toBe(2);
      expect(results[0]?.status).toBe("completed");
      expect(results[1]?.status).toBe("completed");
    });
  });

  describe("Worktree Manager Lifecycle & Out-of-Scope Enforcement (MA-5)", () => {
    it("creates worktree, captures diffs, and enforces scope on modified files", async () => {
      const fixture = createFixture("worktree-scope-fixture", { git: true });

      try {
        const root = fixture.root;
        await fs.mkdir(path.join(root, "src", "auth"), { recursive: true });
        await fs.mkdir(path.join(root, "src", "billing"), { recursive: true });
        await fs.writeFile(
          path.join(root, "src", "auth", "token.ts"),
          "// original token\n",
          "utf8",
        );
        await fs.writeFile(
          path.join(root, "src", "billing", "pay.ts"),
          "// original pay\n",
          "utf8",
        );
        execFileSync("git", ["add", "-A"], { cwd: root, stdio: "ignore" });
        execFileSync("git", ["commit", "-m", "init files", "--no-gpg-sign"], {
          cwd: root,
          stdio: "ignore",
        });

        const worktreeManager = new WorktreeManager(root);

        // 1. Create worktree
        const wt = await worktreeManager.createWorktree({
          agentId: "agt_writer_scoped",
          scope: { write: true, files: ["src/auth/**"] },
        });

        expect(wt.path).toBeDefined();
        expect(wt.branch).toBe("rylow/agt_writer_scoped");

        // 2. Modify in-scope file
        await fs.writeFile(
          path.join(wt.path, "src", "auth", "token.ts"),
          "// updated token\n",
          "utf8",
        );

        const diffRes = await worktreeManager.getWorktreeDiff(wt.path, wt.baseSha);
        expect(diffRes.files.some((f) => f.path.includes("src/auth/token.ts"))).toBe(true);

        // 3. Clean up
        await worktreeManager.removeWorktree(wt.path, "agt_writer_scoped");
      } finally {
        fixture.cleanup();
      }
    });

    it("MA-5: marks subagent as failed if it modifies files outside its declared scope", async () => {
      const fixture = createFixture("worktree-out-of-scope", { git: true });

      try {
        const root = fixture.root;
        await fs.mkdir(path.join(root, "src"), { recursive: true });
        await fs.writeFile(path.join(root, "src", "allowed.ts"), "// allowed\n", "utf8");
        await fs.writeFile(path.join(root, "src", "secret.ts"), "// secret\n", "utf8");
        execFileSync("git", ["add", "-A"], { cwd: root, stdio: "ignore" });
        execFileSync("git", ["commit", "-m", "init files", "--no-gpg-sign"], {
          cwd: root,
          stdio: "ignore",
        });

        const orchestrator = new Orchestrator({
          workspaceRoot: root,
          runnerFn: async (node, ctx) => {
            // Write to a file outside declared scope!
            await fs.writeFile(
              path.join(ctx.cwd, "src", "secret.ts"),
              "// illegally modified!\n",
              "utf8",
            );

            return {
              id: node.id,
              role: node.spec.role,
              status: "completed",
              summary: "Modified files",
              findings: [],
              artifacts: [],
              filesChanged: ["src/secret.ts"],
              checks: [],
              assumptions: [],
              risks: [],
              usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.001, turns: 1 },
              transcript: "events.jsonl",
            };
          },
        });

        const results = await orchestrator.delegate({
          mode: "wait",
          agents: [
            {
              role: "implement",
              task: "Modify allowed files only",
              scope: { write: true, files: ["src/allowed.ts"], worktree: true },
            },
          ],
        });

        const res = results[0];
        expect(res).toBeDefined();
        expect(res?.status).toBe("failed");
        expect(res?.summary).toContain(
          "POLICY_DENIED: Subagent 'implement' modified files outside declared scope",
        );
      } finally {
        fixture.cleanup();
      }
    });
  });
});
