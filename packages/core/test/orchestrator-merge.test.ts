import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { SubagentResult } from "@rylow/protocol";
import { createFixture } from "@rylow/testkit";
import { describe, expect, it } from "vitest";
import {
  describeSubagentResults,
  doPatternsOverlap,
  isFileInScope,
  Orchestrator,
  WorktreeManager,
} from "../src/orchestrator/index.js";
import { SessionStore } from "../src/session/store.js";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString();

function repo(name: string) {
  const fixture = createFixture(name, { git: true });
  return fixture;
}

async function commitAll(root: string) {
  git(root, "add", "-A");
  git(root, "commit", "-m", "init", "--no-gpg-sign");
}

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

const writerSpec = (files: string[]) => ({
  id: "writer-a",
  role: "implement",
  task: "Create the new module file.",
  scope: { write: true, files, worktree: true },
});

describe("writer merge-back (P11-T04)", { timeout: 60000 }, () => {
  it("includes files the writer created in the patch, merges them automatically and frees the locks", async () => {
    const fixture = repo("p11t04-new-file");
    const root = fixture.root;
    try {
      await fs.mkdir(path.join(root, "src"), { recursive: true });
      await fs.writeFile(path.join(root, "src", "old.ts"), "export const a = 1;\n");
      await commitAll(root);

      const checks: Array<{ files: string[] }> = [];
      const sessionDir = path.join(root, ".rylow-test-sessions");
      const store = await SessionStore.create({
        projectRoot: root,
        baseDir: sessionDir,
        model: "mock/model",
      });
      const orchestrator = new Orchestrator({
        workspaceRoot: root,
        sessionStore: store,
        runnerFn: async (node, ctx) => {
          await fs.writeFile(path.join(ctx.cwd, "src", "new.ts"), "export const b = 2;\n");
          return okResult(node);
        },
        postMergeCheck: async ({ filesChanged }) => {
          checks.push({ files: filesChanged });
          return { ran: true, ok: true, summary: "typecheck: passed; test: passed" };
        },
      });

      const [res] = (await orchestrator.delegate({
        mode: "wait",
        agents: [writerSpec(["src/**"])] as never,
      })) as SubagentResult[];

      expect(res?.status).toBe("completed");
      expect(res?.filesChanged).toEqual(["src/new.ts"]);
      // The new file is really in the main workspace now, without the marker file.
      expect(await fs.readFile(path.join(root, "src", "new.ts"), "utf8")).toBe(
        "export const b = 2;\n",
      );
      await expect(fs.access(path.join(root, ".rylow-agent"))).rejects.toThrow();
      // The patch artifact is a real file and contains the new file.
      const patchRef = orchestrator.getMergeInfo(res?.id ?? "")?.patchRef;
      expect(patchRef).toBe(`patches/${res?.id}.patch`);
      const patch = await fs.readFile(path.join(store.sessionDir, patchRef ?? ""), "utf8");
      expect(patch).toContain("src/new.ts");
      expect(patch).not.toContain(".rylow-agent");
      // Post-merge checks ran once, on the merged files, and are in the result.
      expect(checks).toEqual([{ files: ["src/new.ts"] }]);
      expect(res?.checks.map((c) => c.status)).toEqual(["pass"]);
      // Locks and worktree are released without anybody calling mergeSubagent.
      expect(orchestrator.getScopeLocks().getHeldLocks()).toEqual([]);
      expect(await orchestrator.getWorktreeManager().listWorktrees()).toHaveLength(1); // main only
      // A second writer on the same files can now start.
      await expect(
        orchestrator.delegate({
          mode: "wait",
          agents: [{ ...writerSpec(["src/**"]), id: "writer-b" }] as never,
        }),
      ).resolves.toBeDefined();
      await store.close();
    } finally {
      fixture.cleanup();
    }
  });

  it("reports when post-merge checks did not run, and marks failing checks partial", async () => {
    const fixture = repo("p11t04-checks");
    const root = fixture.root;
    try {
      await fs.writeFile(path.join(root, "a.txt"), "a\n");
      await commitAll(root);
      const make = (outcome: { ran: boolean; ok: boolean; summary: string }) =>
        new Orchestrator({
          workspaceRoot: root,
          settings: { keepWorktrees: false },
          runnerFn: async (node, ctx) => {
            await fs.writeFile(path.join(ctx.cwd, `${node.id}.txt`), "x\n");
            return okResult(node);
          },
          postMergeCheck: async () => outcome,
        });

      const [skipped] = (await make({
        ran: false,
        ok: false,
        summary: "run_check needs approval in ask mode",
      }).delegate({ mode: "wait", agents: [writerSpec(["*.txt"])] as never })) as SubagentResult[];
      expect(skipped?.status).toBe("completed");
      expect(skipped?.risks.join(" ")).toContain("Post-merge checks were not run");

      const [failed] = (await make({
        ran: true,
        ok: false,
        summary: "typecheck: failed",
      }).delegate({
        mode: "wait",
        agents: [{ ...writerSpec(["*.txt"]), id: "writer-c" }] as never,
      })) as SubagentResult[];
      expect(failed?.status).toBe("partial");
      expect(failed?.checks[0]?.status).toBe("fail");
      expect(failed?.risks.join(" ")).toContain("FAILED");
    } finally {
      fixture.cleanup();
    }
  });

  it("a conflicting main-tree edit aborts the merge, leaves the tree alone and frees the locks", async () => {
    const fixture = repo("p11t04-conflict");
    const root = fixture.root;
    try {
      await fs.writeFile(path.join(root, "calc.ts"), "export const v = 1;\n");
      await commitAll(root);
      const orchestrator = new Orchestrator({
        workspaceRoot: root,
        // This test is about the abort path itself; the re-run path has its own tests.
        settings: { rerunOnConflict: false },
        runnerFn: async (node, ctx) => {
          await fs.writeFile(path.join(ctx.cwd, "calc.ts"), "export const v = 2;\n");
          // The user edits the same file in the main tree while the writer works.
          await fs.writeFile(path.join(root, "calc.ts"), "export const v = 3; // user\n");
          return okResult(node);
        },
      });
      const [res] = (await orchestrator.delegate({
        mode: "wait",
        agents: [writerSpec(["calc.ts"])] as never,
      })) as SubagentResult[];
      expect(res?.status).toBe("failed");
      expect(res?.summary).toContain("MERGE_CONFLICT");
      expect(res?.filesChanged).toEqual([]);
      expect(await fs.readFile(path.join(root, "calc.ts"), "utf8")).toBe(
        "export const v = 3; // user\n",
      );
      expect(orchestrator.getScopeLocks().getHeldLocks()).toEqual([]);
    } finally {
      fixture.cleanup();
    }
  });

  it("a failed merge never wipes unrelated uncommitted work", async () => {
    const fixture = repo("p11t04-nowipe");
    const root = fixture.root;
    try {
      await fs.writeFile(path.join(root, "calc.ts"), "export const v = 1;\n");
      await commitAll(root);
      await fs.writeFile(path.join(root, "notes.md"), "my uncommitted notes\n");
      const orchestrator = new Orchestrator({
        workspaceRoot: root,
        runnerFn: async (node, ctx) => {
          await fs.writeFile(path.join(ctx.cwd, "calc.ts"), "export const v = 2;\n");
          await fs.writeFile(path.join(root, "calc.ts"), "export const v = 9;\n");
          return okResult(node);
        },
      });
      await orchestrator.delegate({
        mode: "wait",
        agents: [writerSpec(["calc.ts"])] as never,
      });
      expect(await fs.readFile(path.join(root, "notes.md"), "utf8")).toBe("my uncommitted notes\n");
    } finally {
      fixture.cleanup();
    }
  });

  it("getWorktreeDiff lists new, modified and deleted files but not the marker", async () => {
    const fixture = repo("p11t04-diff");
    const root = fixture.root;
    try {
      await fs.writeFile(path.join(root, "keep.txt"), "k\n");
      await fs.writeFile(path.join(root, "gone.txt"), "g\n");
      await commitAll(root);
      const wm = new WorktreeManager(root);
      const wt = await wm.createWorktree({
        agentId: "agt_diff",
        scope: { write: true, files: [] },
      });
      await fs.writeFile(path.join(wt.path, "fresh file.txt"), "n\n");
      await fs.writeFile(path.join(wt.path, "keep.txt"), "k2\n");
      await fs.rm(path.join(wt.path, "gone.txt"));
      const diff = await wm.getWorktreeDiff(wt.path, wt.baseSha);
      expect(diff.files.map((f) => f.path).sort()).toEqual([
        "fresh file.txt",
        "gone.txt",
        "keep.txt",
      ]);
      expect(diff.diff).not.toContain(".rylow-agent");
      await wm.removeWorktree(wt.path, "agt_diff");
    } finally {
      fixture.cleanup();
    }
  });
});

describe("scope patterns use glob semantics (P11-T04)", () => {
  it("detects overlaps between globs and literals", () => {
    expect(doPatternsOverlap("src/**/*.ts", "src/a/b.ts")).toBe(true);
    expect(doPatternsOverlap("src/**", "src/a/b.ts")).toBe(true);
    expect(doPatternsOverlap("src/a/**", "src/b/**")).toBe(false);
    expect(doPatternsOverlap("src/a.ts", "src/b.ts")).toBe(false);
    expect(doPatternsOverlap("src/", "src/x/y.ts")).toBe(true);
    expect(doPatternsOverlap("src/[ab].ts", "src/a.ts")).toBe(true);
    expect(doPatternsOverlap("src/[ab].ts", "src/c.ts")).toBe(false);
  });

  it("is case-insensitive only on Windows", () => {
    expect(doPatternsOverlap("SRC/A.ts", "src/a.ts")).toBe(process.platform === "win32");
    expect(isFileInScope(["SRC/**"], "src/a.ts")).toBe(process.platform === "win32");
  });

  it("scope checks are exact: no parent escapes, *.md covers only the top level", () => {
    expect(isFileInScope(["src/**"], "../src/a.ts")).toBe(false);
    expect(isFileInScope(["src/**"], "src/../etc/x")).toBe(false);
    expect(isFileInScope(["*.md"], "docs/a.md")).toBe(false);
    expect(isFileInScope(["**/*.md"], "docs/a.md")).toBe(true);
    expect(isFileInScope(["src/a.ts"], "./src/a.ts")).toBe(true);
    expect(isFileInScope([], "a.ts")).toBe(false);
  });
});

describe("subagent evidence is verified before the lead agent sees it (P11-T04)", () => {
  it("flags claims whose path:line does not exist, is out of range or escapes the workspace", async () => {
    const fixture = repo("p11t04-evidence");
    const root = fixture.root;
    try {
      await fs.writeFile(path.join(root, "real.ts"), "line1\nline2\n");
      const orchestrator = new Orchestrator({ workspaceRoot: root });
      const result = okResult(
        { id: "agt_x", spec: { role: "explore" } },
        {
          findings: [
            { claim: "good", evidence: ["real.ts:2"], confidence: "high" },
            { claim: "missing file", evidence: ["nope.ts:1"], confidence: "high" },
            { claim: "bad line", evidence: ["real.ts:99"], confidence: "medium" },
            {
              claim: "escape",
              evidence: [`../${path.basename(root)}-evil/x.ts:1`],
              confidence: "low",
            },
          ],
        },
      );
      const [out] = describeSubagentResults(orchestrator, [result]) as Array<{
        verification: {
          findings: string;
          unverifiedClaims: Array<{ claim: string }>;
          verifiedDone: boolean;
        };
      }>;
      expect(out?.verification.findings).toBe("1/4 cite evidence that checks out");
      expect(out?.verification.unverifiedClaims.map((c) => c.claim)).toEqual([
        "missing file",
        "bad line",
        "escape",
      ]);
      expect(out?.verification.verifiedDone).toBe(false);
    } finally {
      fixture.cleanup();
    }
  });
});
