import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { SubagentResult } from "@rylow/protocol";
import { createFixture } from "@rylow/testkit";
import { describe, expect, it } from "vitest";
import { Orchestrator, WorktreeManager } from "../src/orchestrator/index.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString();

const ok = (node: { id: string; spec: { role: string } }): SubagentResult => ({
  id: node.id,
  role: node.spec.role,
  status: "completed",
  summary: "done",
  findings: [],
  artifacts: [],
  filesChanged: [],
  checks: [],
  assumptions: [],
  risks: [],
  usage: { inputTokens: 10, outputTokens: 5, costUsd: 0, turns: 1 },
  transcript: "x",
});

const lines = (n: number, override: Record<number, string> = {}) =>
  `${Array.from({ length: n }, (_, i) => override[i + 1] ?? `l${i + 1}`).join("\n")}\n`;

const writer = {
  id: "w",
  role: "implement",
  task: "Change line three of the file.",
  scope: { write: true, files: ["a.txt"], worktree: true },
};

async function setup(name: string) {
  const fixture = createFixture(name, { git: true });
  await fs.writeFile(path.join(fixture.root, "a.txt"), lines(10));
  git(fixture.root, "add", "-A");
  git(fixture.root, "commit", "-m", "init", "--no-gpg-sign");
  return fixture;
}

describe("merge ladder", { timeout: 120000 }, () => {
  it("rebases the writer onto edits the user made meanwhile (no re-run needed)", async () => {
    const fixture = await setup("b6-rebase");
    const root = fixture.root;
    try {
      let runs = 0;
      const orchestrator = new Orchestrator({
        workspaceRoot: root,
        agentDirs: [],
        runnerFn: async (node, ctx) => {
          runs++;
          await fs.writeFile(path.join(ctx.cwd, "a.txt"), lines(10, { 3: "WRITER" }));
          // The user edits line 5 (inside the patch context) while the writer works.
          await fs.writeFile(path.join(root, "a.txt"), lines(10, { 5: "USER" }));
          return ok(node);
        },
      });
      const [res] = (await orchestrator.delegate({
        agents: [writer],
        mode: "wait",
      })) as SubagentResult[];
      expect(runs).toBe(1);
      expect(res?.status).toBe("completed");
      expect(orchestrator.getMergeInfo(res?.id ?? "")?.status).toBe("merged");
      expect(await fs.readFile(path.join(root, "a.txt"), "utf8")).toBe(
        lines(10, { 3: "WRITER", 5: "USER" }),
      );
      expect(git(root, "diff", "--cached", "--name-only").trim()).toBe("");
      expect(await new WorktreeManager(root).listWorktrees()).toHaveLength(1); // only the main one
    } finally {
      fixture.cleanup();
    }
  });

  it("re-runs the writer once on the current code after a conflict a rebase cannot fix", async () => {
    const fixture = await setup("b6-rerun");
    const root = fixture.root;
    try {
      const seen: string[] = [];
      const orchestrator = new Orchestrator({
        workspaceRoot: root,
        agentDirs: [],
        runnerFn: async (node, ctx) => {
          const current = await fs.readFile(path.join(ctx.cwd, "a.txt"), "utf8");
          seen.push(node.spec.task);
          if (seen.length === 1) {
            await fs.writeFile(path.join(ctx.cwd, "a.txt"), lines(10, { 3: "WRITER" }));
            await fs.writeFile(path.join(root, "a.txt"), lines(10, { 3: "USER" }));
          } else {
            expect(current).toContain("USER"); // sees the new base
            await fs.writeFile(path.join(ctx.cwd, "a.txt"), lines(10, { 3: "USER+WRITER" }));
          }
          return ok(node);
        },
      });
      const [res] = (await orchestrator.delegate({
        agents: [writer],
        mode: "wait",
      })) as SubagentResult[];
      expect(seen).toHaveLength(2);
      expect(seen[1]).toContain("could not be merged");
      expect(res?.status).toBe("completed");
      expect(orchestrator.getMergeInfo(res?.id ?? "")?.status).toBe("merged");
      expect(await fs.readFile(path.join(root, "a.txt"), "utf8")).toBe(
        lines(10, { 3: "USER+WRITER" }),
      );
      expect(res?.usage.turns).toBe(2);
      expect(orchestrator.getScopeLocks().findConflict("x", ["a.txt"])).toBeNull();
    } finally {
      fixture.cleanup();
    }
  });

  it("reports the conflict and frees everything when rerunOnConflict is off", async () => {
    const fixture = await setup("b6-norerun");
    const root = fixture.root;
    try {
      let runs = 0;
      const orchestrator = new Orchestrator({
        workspaceRoot: root,
        agentDirs: [],
        settings: { rerunOnConflict: false },
        runnerFn: async (node, ctx) => {
          runs++;
          await fs.writeFile(path.join(ctx.cwd, "a.txt"), lines(10, { 3: "WRITER" }));
          await fs.writeFile(path.join(root, "a.txt"), lines(10, { 3: "USER" }));
          return ok(node);
        },
      });
      const [res] = (await orchestrator.delegate({
        agents: [writer],
        mode: "wait",
      })) as SubagentResult[];
      expect(runs).toBe(1);
      expect(res?.status).toBe("failed");
      expect(res?.summary).toContain("MERGE_CONFLICT");
      expect(await fs.readFile(path.join(root, "a.txt"), "utf8")).toBe(lines(10, { 3: "USER" }));
      expect(orchestrator.getScopeLocks().findConflict("x", ["a.txt"])).toBeNull();
    } finally {
      fixture.cleanup();
    }
  });
});
