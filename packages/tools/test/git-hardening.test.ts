import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createFixture, type FixtureRepo } from "@rylow/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeGitDiff, executeGitLog, executeGitStatus } from "../src/git/index.js";
import { executeGitWorktree } from "../src/git/worktree.js";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

describe("git tools hardening (B4)", () => {
  let fixture: FixtureRepo;
  let root: string;

  beforeEach(async () => {
    fixture = createFixture("git-hardening", { git: true });
    root = fixture.root;
    await fs.mkdir(path.join(root, "src"), { recursive: true });
    await fs.writeFile(path.join(root, "src", "app.ts"), "export const a = 1;\n", "utf8");
    git(root, "add", "-A");
    git(root, "commit", "-m", "init", "--no-gpg-sign");
  });

  afterEach(() => {
    fixture.cleanup();
  });

  describe("option injection (TOOLS-GIT-01/02)", () => {
    it("git_diff rejects a base that starts with a dash and writes no file", async () => {
      const target = path.join(root, "pwned.txt");
      const res = await executeGitDiff(
        { base: `--output=${target}`, stat: false, maxBytes: 60000 },
        root,
      );
      expect(res.ok).toBe(false);
      await expect(fs.access(target)).rejects.toThrow();
    });

    it("git_log rejects a ref that starts with a dash and writes no file", async () => {
      const target = path.join(root, "pwned-log.txt");
      const res = await executeGitLog({ maxCount: 5, ref: `--output=${target}` }, root);
      expect(res.ok).toBe(false);
      await expect(fs.access(target)).rejects.toThrow();
    });

    it("git_log and git_diff still accept normal refs", async () => {
      const sha = git(root, "rev-parse", "HEAD").trim();
      const log = await executeGitLog({ maxCount: 5, ref: sha }, root);
      expect(log.ok).toBe(true);
      expect(log.data?.commits.length).toBeGreaterThanOrEqual(1);
      const noRef = await executeGitLog({ maxCount: 5 }, root);
      expect(noRef.data?.commits.length).toBeGreaterThanOrEqual(1);
      const diff = await executeGitDiff({ base: sha, stat: false, maxBytes: 60000 }, root);
      expect(diff.ok).toBe(true);
    });

    it("git_diff says session and checkpoint bases are unsupported", async () => {
      const res = await executeGitDiff({ base: "session", stat: false, maxBytes: 60000 }, root);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("not supported");
    });
  });

  it("git_diff redacts secrets in diff text (CROSS-CUTTING-10)", async () => {
    await fs.writeFile(
      path.join(root, "src", "app.ts"),
      'export const key = "AKIAIOSFODNN7EXAMPLE";\n',
      "utf8",
    );
    const res = await executeGitDiff({ base: "HEAD", stat: false, maxBytes: 60000 }, root);
    expect(res.ok).toBe(true);
    expect(res.data?.diff).not.toContain("AKIAIOSFODNN7EXAMPLE");
  });

  it("git_status and git_diff keep to the workspace subdirectory (TOOLS-GIT-03)", async () => {
    const pkg = path.join(root, "src");
    await fs.writeFile(path.join(root, "src", "app.ts"), "export const a = 2;\n", "utf8");
    await fs.writeFile(path.join(root, "outside.txt"), "x\n", "utf8");
    await fs.writeFile(path.join(root, "src", "new.ts"), "x\n", "utf8");
    const status = await executeGitStatus({}, pkg);
    expect(status.data?.unstaged.map((f) => f.path)).toEqual(["app.ts"]);
    expect(status.data?.untracked).toEqual(["new.ts"]);
    const diff = await executeGitDiff({ base: "HEAD", stat: false, maxBytes: 60000 }, pkg);
    expect(diff.data?.files.map((f) => f.path)).toEqual(["app.ts"]);
  });

  describe("git_worktree safety (TOOLS-WT-01/02/03)", () => {
    it("remove refuses '.', '..' and a plain directory and deletes nothing", async () => {
      await fs.mkdir(path.join(root, "keep"), { recursive: true });
      await fs.writeFile(path.join(root, "keep", "f.txt"), "keep\n", "utf8");
      for (const p of [".", "..", "keep", "src"]) {
        const res = await executeGitWorktree({ action: "remove", path: p, force: true }, root);
        expect(res.ok).toBe(false);
      }
      expect(await fs.readFile(path.join(root, "keep", "f.txt"), "utf8")).toBe("keep\n");
      expect(await fs.readFile(path.join(root, "src", "app.ts"), "utf8")).toContain("a = 1");
    });

    it("remove refuses a registered worktree that has no marker", async () => {
      const wt = path.join(path.dirname(root), `${path.basename(root)}-nomarker`);
      git(root, "worktree", "add", "--detach", wt, "HEAD");
      try {
        const res = await executeGitWorktree({ action: "remove", path: wt, force: false }, root);
        expect(res.ok).toBe(false);
        await expect(fs.access(wt)).resolves.toBeUndefined();
      } finally {
        git(root, "worktree", "remove", "--force", wt);
      }
    });

    it("add refuses a path inside the workspace and keeps its files", async () => {
      const res = await executeGitWorktree(
        { action: "add", agentId: "agt_x", path: "src", force: true },
        root,
      );
      expect(res.ok).toBe(false);
      expect(await fs.readFile(path.join(root, "src", "app.ts"), "utf8")).toContain("a = 1");
    });

    it("add refuses an existing non-empty directory outside the workspace", async () => {
      const dir = path.join(path.dirname(root), `${path.basename(root)}-existing`);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "precious.txt"), "data\n", "utf8");
      try {
        const res = await executeGitWorktree(
          { action: "add", agentId: "agt_y", path: dir, force: true },
          root,
        );
        expect(res.ok).toBe(false);
        expect(await fs.readFile(path.join(dir, "precious.txt"), "utf8")).toBe("data\n");
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });

    it("add never deletes a user branch and rejects bad ids and branch names", async () => {
      git(root, "branch", "feature/login");
      const res = await executeGitWorktree(
        { action: "add", agentId: "agt_z", branch: "feature/login", force: false },
        root,
      );
      expect(res.ok).toBe(false);
      expect(res.error).toContain("BRANCH_EXISTS");
      expect(git(root, "branch", "--list", "feature/login")).toContain("feature/login");

      const badId = await executeGitWorktree(
        { action: "add", agentId: "../evil", force: false },
        root,
      );
      expect(badId.ok).toBe(false);
      const badBranch = await executeGitWorktree(
        { action: "add", agentId: "agt_q", branch: "--detach", force: false },
        root,
      );
      expect(badBranch.ok).toBe(false);
    });

    it("diff includes files the subagent created, with tab-parsed names", async () => {
      const added = await executeGitWorktree(
        { action: "add", agentId: "agt_d", force: false },
        root,
      );
      expect(added.ok).toBe(true);
      const wt = added.data?.path ?? "";
      try {
        await fs.writeFile(path.join(wt, "new file.ts"), "export {};\n", "utf8");
        const diff = await executeGitWorktree(
          { action: "diff", agentId: "agt_d", force: false },
          root,
        );
        expect(diff.ok).toBe(true);
        expect(diff.data?.files?.map((f) => f.path)).toContain("new file.ts");
        expect(diff.data?.diff).toContain("new file.ts");
      } finally {
        await executeGitWorktree({ action: "remove", agentId: "agt_d", force: true }, root);
      }
    });
  });
});
