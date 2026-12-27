import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createFixture } from "@rylow/testkit";
import { describe, expect, it } from "vitest";
import { executeGitWorktree, gitWorktreeContract } from "../src/git/worktree.js";

describe("git_worktree Tool & Worktree Isolation (M4-T04)", () => {
  it("contract specifies R1 risk with dynamic R0 for list/diff and R3 for remove", () => {
    expect(gitWorktreeContract.name).toBe("git_worktree");
    expect(gitWorktreeContract.risk).toBe("R1");
    expect(gitWorktreeContract.concurrencySafe).toBe(false);

    expect(gitWorktreeContract.riskOf?.({ action: "list" })).toBe("R0");
    expect(gitWorktreeContract.riskOf?.({ action: "diff" })).toBe("R0");
    expect(gitWorktreeContract.riskOf?.({ action: "add" })).toBe("R1");
    expect(gitWorktreeContract.riskOf?.({ action: "remove" })).toBe("R3");
    expect(gitWorktreeContract.riskOf?.({ action: "prune" })).toBe("R1");
  });

  it("reports an unknown base ref without creating a worktree (P07-GIT)", async () => {
    const fixture = createFixture("worktree-badref", { git: true });
    try {
      await fs.writeFile(path.join(fixture.root, "a.txt"), "a\n", "utf8");
      execFileSync("git", ["add", "-A"], { cwd: fixture.root, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init", "--no-gpg-sign"], {
        cwd: fixture.root,
        stdio: "ignore",
      });
      const res = await executeGitWorktree(
        { action: "add", agentId: "agt_badref", baseSha: "no-such-ref" },
        fixture.root,
      );
      expect(res.ok).toBe(false);
      expect(res.error).toContain("Failed to resolve base ref 'no-such-ref'");
      expect(res.data?.isGitRepo).not.toBe(false);
    } finally {
      fixture.cleanup();
    }
  });

  it("handles non-git workspaces gracefully", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-nongit-worktree-"));
    try {
      const res = await executeGitWorktree({ action: "list" }, tmpDir);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("Workspace is not a git repository.");
      expect(res.data?.isGitRepo).toBe(false);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("adds, lists, diffs, removes, and prunes git worktrees", async () => {
    const fixture = createFixture("worktree-e2e", { git: true });

    try {
      const root = fixture.root;
      await fs.mkdir(path.join(root, "src"), { recursive: true });
      await fs.writeFile(path.join(root, "src", "app.ts"), "console.log('original');\n", "utf8");
      await fs.writeFile(path.join(root, "README.md"), "# Readme\n", "utf8");
      execFileSync("git", ["add", "-A"], { cwd: root, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init files", "--no-gpg-sign"], {
        cwd: root,
        stdio: "ignore",
      });

      const agentId = "agt_writer_test_1";

      // 1. Add worktree
      const addRes = await executeGitWorktree(
        {
          action: "add",
          agentId,
          sessionId: "ses_test_123",
          scope: { write: true, files: ["src/**"] },
        },
        root,
      );

      expect(addRes.ok).toBe(true);
      expect(addRes.data?.path).toBeDefined();
      const wtPath = addRes.data?.path ?? "";
      expect(addRes.data?.branch).toBe(`rylow/${agentId}`);
      expect(addRes.data?.baseSha).toBeDefined();

      // Verify worktree exists on disk
      const appContent = await fs.readFile(path.join(wtPath, "src", "app.ts"), "utf8");
      expect(appContent).toBe("console.log('original');\n");

      // Verify .rylow-agent marker exists
      const markerRaw = await fs.readFile(path.join(wtPath, ".rylow-agent"), "utf8");
      const marker = JSON.parse(markerRaw);
      expect(marker.agentId).toBe(agentId);
      expect(marker.sessionId).toBe("ses_test_123");
      expect(marker.scope.files).toEqual(["src/**"]);

      // 2. List worktrees
      const listRes = await executeGitWorktree({ action: "list" }, root);
      expect(listRes.ok).toBe(true);
      expect(listRes.data?.worktrees).toBeDefined();
      const found = listRes.data?.worktrees?.find((w) => w.agentId === agentId);
      expect(found).toBeDefined();
      expect(path.resolve(found?.path ?? "")).toBe(path.resolve(wtPath));
      expect(found?.scope?.files).toEqual(["src/**"]);

      // 3. Make changes inside worktree
      await fs.writeFile(
        path.join(wtPath, "src", "app.ts"),
        "console.log('modified in worktree');\n",
        "utf8",
      );

      // 4. Produce diff
      const diffRes = await executeGitWorktree(
        {
          action: "diff",
          agentId,
        },
        root,
      );

      expect(diffRes.ok).toBe(true);
      expect(diffRes.data?.diff).toContain("-console.log('original');");
      expect(diffRes.data?.diff).toContain("+console.log('modified in worktree');");
      expect(diffRes.data?.files?.some((f) => f.path.includes("src/app.ts"))).toBe(true);

      // Verify the main repository root is untouched!
      const mainAppContent = await fs.readFile(path.join(root, "src", "app.ts"), "utf8");
      expect(mainAppContent).toBe("console.log('original');\n");

      // 5. Remove worktree
      const removeRes = await executeGitWorktree(
        {
          action: "remove",
          agentId,
        },
        root,
      );

      expect(removeRes.ok).toBe(true);
      expect(removeRes.data?.removed).toBe(true);

      // Verify worktree directory is removed
      let dirExists = true;
      try {
        await fs.access(wtPath);
      } catch {
        dirExists = false;
      }
      expect(dirExists).toBe(false);

      // 6. Prune orphaned worktrees
      const pruneRes = await executeGitWorktree({ action: "prune" }, root);
      expect(pruneRes.ok).toBe(true);
      expect(pruneRes.data?.pruned).toBeDefined();
    } finally {
      fixture.cleanup();
    }
  });
});
