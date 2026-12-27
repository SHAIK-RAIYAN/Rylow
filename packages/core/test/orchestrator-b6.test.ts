import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { SubagentResult } from "@rylow/protocol";
import { createFixture } from "@rylow/testkit";
import { describe, expect, it } from "vitest";
import { Orchestrator, WorktreeManager } from "../src/orchestrator/index.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString();

const okResult = (
  node: { id: string; spec: { role: string } },
  extra: Partial<SubagentResult> = {},
): SubagentResult => ({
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
  ...extra,
});

const reader = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  role: "explore",
  task: "Look at the code and report.",
  ...extra,
});

const writerSpec = (id: string, files: string[]) => ({
  id,
  role: "implement",
  task: "Create the new module file.",
  scope: { write: true, files, worktree: true },
});

describe("subagent budgets", { timeout: 30000 }, () => {
  it("aborts a run as soon as its token budget is passed, even at $0 cost", async () => {
    const orchestrator = new Orchestrator({
      abortGraceMs: 50,
      runnerFn: async (node, ctx) => {
        for (let i = 0; i < 100; i++) {
          if (ctx.signal.aborted) break;
          ctx.onUsage?.(400, 0);
          await new Promise((r) => setTimeout(r, 1));
        }
        return okResult(node, { status: "cancelled", summary: "stopped" });
      },
    });
    const [res] = (await orchestrator.delegate({
      agents: [reader("a", { budget: { maxTokens: 1000 } })],
      mode: "wait",
    })) as SubagentResult[];
    expect(res?.status).toBe("budget_exceeded");
    expect(res?.summary).toContain("token budget");
    expect(orchestrator.getSubagentSpend().tokens).toBeLessThan(2000);
  });

  it("does not stop a free model that stays inside its token budget", async () => {
    const orchestrator = new Orchestrator({
      runnerFn: async (node, ctx) => {
        ctx.onUsage?.(100, 0);
        return okResult(node);
      },
    });
    const [res] = (await orchestrator.delegate({
      agents: [reader("a", { budget: { maxTokens: 1000 } })],
      mode: "wait",
    })) as SubagentResult[];
    expect(res?.status).toBe("completed");
  });
});

describe("scheduling", { timeout: 30000 }, () => {
  it("re-pumps a DAG that was blocked by another DAG's running nodes", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const orchestrator = new Orchestrator({
      settings: { maxConcurrent: 1 },
      runnerFn: async (node) => {
        if (node.specId === "first") await gate;
        return okResult(node);
      },
    });
    const first = orchestrator.delegate({ agents: [reader("first")], mode: "wait" });
    await new Promise((r) => setTimeout(r, 20));
    const second = orchestrator.delegate({ agents: [reader("second")], mode: "wait" });
    await new Promise((r) => setTimeout(r, 20));
    release?.();
    const both = await Promise.race([
      Promise.all([first, second]),
      new Promise((_, rej) => setTimeout(() => rej(new Error("hung")), 5000)),
    ]);
    expect(both).toHaveLength(2);
  });

  it("registers nothing when the DAG is invalid", async () => {
    const orchestrator = new Orchestrator({ runnerFn: async (node) => okResult(node) });
    await expect(
      orchestrator.delegate({
        agents: [reader("a", { dependsOn: ["missing"] })],
        mode: "wait",
      }),
    ).rejects.toThrow(/unknown subagent/);
    expect(orchestrator.listAgents()).toHaveLength(0);
    expect(await orchestrator.agentWait({ timeoutSec: 1 })).toEqual([]);
  });

  it("caps dependency context so dependents still validate", async () => {
    const seen: number[] = [];
    const orchestrator = new Orchestrator({
      runnerFn: async (node) => {
        seen.push(node.spec.inputs?.context?.length ?? 0);
        return okResult(node, { summary: "x".repeat(6000) });
      },
    });
    await orchestrator.delegate({
      agents: [
        reader("a"),
        reader("b", { dependsOn: ["a"] }),
        reader("c", { dependsOn: ["a", "b"] }),
      ],
      mode: "wait",
    });
    expect(seen.length).toBe(3);
    for (const n of seen) expect(n).toBeLessThanOrEqual(4000);
  });

  it("agent_wait returns each result once and not the history", async () => {
    const orchestrator = new Orchestrator({ runnerFn: async (node) => okResult(node) });
    await orchestrator.delegate({ agents: [reader("old")], mode: "wait" });
    const handles = (await orchestrator.delegate({
      agents: [reader("new")],
      mode: "background",
    })) as Array<{ id: string }>;
    const results = await orchestrator.agentWait({ timeoutSec: 5 });
    expect(results.map((r) => r.id)).toEqual([handles[0]?.id]);
  });

  it("agent_wait stops waiting when its signal aborts", async () => {
    const orchestrator = new Orchestrator({
      abortGraceMs: 10,
      runnerFn: (node, ctx) =>
        new Promise((resolve) => {
          ctx.signal.addEventListener("abort", () => resolve(okResult(node)));
        }),
    });
    const handles = (await orchestrator.delegate({
      agents: [reader("slow")],
      mode: "background",
    })) as Array<{ id: string }>;
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    const started = Date.now();
    await orchestrator.agentWait({ timeoutSec: 60 }, { signal: ac.signal });
    expect(Date.now() - started).toBeLessThan(5000);
    await orchestrator.agentCancel({ ids: handles.map((h) => h.id) });
  });

  it("drops its abort listener on the caller's signal once a background run finishes", async () => {
    const orchestrator = new Orchestrator({ runnerFn: async (node) => okResult(node) });
    const signal = new AbortController().signal;
    let live = 0;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((...a: Parameters<typeof add>) => {
      live++;
      add(...a);
    }) as typeof add;
    signal.removeEventListener = ((...a: Parameters<typeof remove>) => {
      live--;
      remove(...a);
    }) as typeof remove;
    await orchestrator.delegate({ agents: [reader("bg")], mode: "background" }, { signal });
    await orchestrator.agentWait({ timeoutSec: 5 });
    await new Promise((r) => setTimeout(r, 20));
    expect(live).toBe(0);
  });

  it("cancel does not overwrite a finished result", async () => {
    const orchestrator = new Orchestrator({
      runnerFn: async (node) => okResult(node, { status: "partial", summary: "half" }),
    });
    const [res] = (await orchestrator.delegate({
      agents: [reader("p")],
      mode: "wait",
    })) as SubagentResult[];
    expect(await orchestrator.agentCancel({ ids: [res?.id ?? ""] })).toEqual([]);
    const after = await orchestrator.agentWait({ ids: [res?.id ?? ""], timeoutSec: 1 });
    expect(after[0]?.status).toBe("partial");
  });
});

describe("worktrees", { timeout: 60000 }, () => {
  it("bases a writer on the dirty working tree and merges onto it", async () => {
    const fixture = createFixture("b6-dirty", { git: true });
    const root = fixture.root;
    try {
      await fs.mkdir(path.join(root, "src"), { recursive: true });
      await fs.writeFile(path.join(root, "src", "a.ts"), "export const a = 1;\n");
      git(root, "add", "-A");
      git(root, "commit", "-m", "init", "--no-gpg-sign");
      // Uncommitted edit and an untracked file the writer must see.
      await fs.writeFile(path.join(root, "src", "a.ts"), "export const a = 2;\n");
      await fs.writeFile(path.join(root, "src", "u.ts"), "export const u = 1;\n");

      let sawDirty = "";
      const orchestrator = new Orchestrator({
        workspaceRoot: root,
        runnerFn: async (node, ctx) => {
          sawDirty = await fs.readFile(path.join(ctx.cwd, "src", "a.ts"), "utf8");
          await fs.writeFile(path.join(ctx.cwd, "src", "b.ts"), "export const b = 3;\n");
          expect(await fs.readFile(path.join(ctx.cwd, "src", "u.ts"), "utf8")).toContain("u = 1");
          return okResult(node);
        },
      });
      const [res] = (await orchestrator.delegate({
        agents: [writerSpec("w", ["src/b.ts"])],
        mode: "wait",
      })) as SubagentResult[];
      expect(sawDirty).toContain("a = 2");
      expect(res?.status).toBe("completed");
      expect(res?.filesChanged).toEqual(["src/b.ts"]);
      // The user's unstaged edit survives and nothing was staged.
      expect(await fs.readFile(path.join(root, "src", "a.ts"), "utf8")).toContain("a = 2");
      expect(await fs.readFile(path.join(root, "src", "b.ts"), "utf8")).toContain("b = 3");
      expect(git(root, "diff", "--cached", "--name-only").trim()).toBe("");
    } finally {
      fixture.cleanup();
    }
  });

  it("releases the lock and the worktree after a merge conflict, and on a manual merge", async () => {
    const fixture = createFixture("b6-conflict", { git: true });
    const root = fixture.root;
    try {
      await fs.mkdir(path.join(root, "src"), { recursive: true });
      await fs.writeFile(path.join(root, "src", "a.ts"), "line1\nline2\nline3\n");
      git(root, "add", "-A");
      git(root, "commit", "-m", "init", "--no-gpg-sign");

      const orchestrator = new Orchestrator({
        workspaceRoot: root,
        settings: { autoMerge: false },
        runnerFn: async (node, ctx) => {
          await fs.writeFile(path.join(ctx.cwd, "src", "a.ts"), "line1\nCHANGED-BY-AGENT\nline3\n");
          return okResult(node);
        },
      });
      const [res] = (await orchestrator.delegate({
        agents: [writerSpec("w", ["src/a.ts"])],
        mode: "wait",
      })) as SubagentResult[];
      const id = res?.id ?? "";
      // The user edits the same line meanwhile.
      await fs.writeFile(path.join(root, "src", "a.ts"), "line1\nCHANGED-BY-USER\nline3\n");
      const merged = await orchestrator.mergeSubagent({ subagentId: id });
      expect(merged.conflict).toBe(true);
      expect(orchestrator.getScopeLocks().findConflict("other", ["src/a.ts"])).toBeNull();
      const worktrees = await new WorktreeManager(root).listWorktrees();
      expect(worktrees.filter((w) => w.agentId === id)).toHaveLength(0);
      expect(await fs.readFile(path.join(root, "src", "a.ts"), "utf8")).toContain("BY-USER");
    } finally {
      fixture.cleanup();
    }
  });

  it("prunes a worktree leaked by a dead process but keeps a live one", async () => {
    const fixture = createFixture("b6-prune", { git: true });
    const root = fixture.root;
    try {
      await fs.writeFile(path.join(root, "a.txt"), "x\n");
      git(root, "add", "-A");
      git(root, "commit", "-m", "init", "--no-gpg-sign");
      const manager = new WorktreeManager(root);
      const dead = await manager.createWorktree({ agentId: "agt_dead" });
      const live = await manager.createWorktree({ agentId: "agt_live" });
      const marker = path.join(dead.path, ".rylow-agent");
      const body = JSON.parse(await fs.readFile(marker, "utf8")) as Record<string, unknown>;
      body.pid = 2 ** 22 + 4321;
      await fs.writeFile(marker, JSON.stringify(body));

      const removed = await manager.pruneWorktrees();
      expect(removed).toBe(1);
      const left = (await manager.listWorktrees()).map((w) => w.agentId);
      expect(left).toContain("agt_live");
      expect(left).not.toContain("agt_dead");
      await manager.removeWorktree(live.path, "agt_live");
    } finally {
      fixture.cleanup();
    }
  });

  it("a failed worktree setup ends with a result and frees the lock", async () => {
    const fixture = createFixture("b6-nogit", { git: false });
    try {
      const orchestrator = new Orchestrator({
        workspaceRoot: fixture.root,
        runnerFn: async (node) => okResult(node),
      });
      const [res] = (await orchestrator.delegate({
        agents: [writerSpec("w", ["a.ts"])],
        mode: "wait",
      })) as SubagentResult[];
      expect(res?.status).toBe("failed");
      expect(orchestrator.getScopeLocks().findConflict("x", ["a.ts"])).toBeNull();
    } finally {
      fixture.cleanup();
    }
  });
});
