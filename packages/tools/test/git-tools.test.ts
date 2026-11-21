import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createFixture, type FixtureRepo } from "@rylow/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  executeGitDiff,
  executeGitLog,
  executeGitStatus,
  gitDiffContract,
  gitLogContract,
  gitStatusContract,
} from "../src/git/index.js";

describe("Git Read Tools (M1-T22)", () => {
  let fixture: FixtureRepo;
  let nonGitDir: string;

  beforeEach(async () => {
    fixture = createFixture("git-test", { git: true });
    nonGitDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-nongit-"));
  });

  afterEach(async () => {
    fixture.cleanup();
    try {
      await fs.rm(nonGitDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  describe("git_status", () => {
    it("contract specifies R0 and concurrencySafe: true", () => {
      expect(gitStatusContract.name).toBe("git_status");
      expect(gitStatusContract.risk).toBe("R0");
      expect(gitStatusContract.concurrencySafe).toBe(true);
    });

    it("handles non-git workspaces gracefully", async () => {
      const res = await executeGitStatus({}, nonGitDir);
      expect(res.ok).toBe(true);
      expect(res.data?.isGitRepo).toBe(false);
      expect(res.data?.branch).toBeNull();
      expect(res.data?.staged).toHaveLength(0);
      expect(res.data?.unstaged).toHaveLength(0);
      expect(res.data?.untracked).toHaveLength(0);
    });

    it("reports clean status on freshly initialized repository", async () => {
      const res = await executeGitStatus({}, fixture.root);
      expect(res.ok).toBe(true);
      expect(res.data?.isGitRepo).toBe(true);
      expect(typeof res.data?.branch).toBe("string");
      expect(res.data?.staged).toHaveLength(0);
      expect(res.data?.unstaged).toHaveLength(0);
      expect(res.data?.untracked).toHaveLength(0);
    });

    it("detects untracked, staged, and unstaged modifications accurately", async () => {
      // 1. Untracked file
      const untrackedFile = path.join(fixture.root, "new-file.txt");
      await fs.writeFile(untrackedFile, "hello new", "utf8");

      let status = await executeGitStatus({}, fixture.root);
      expect(status.ok).toBe(true);
      expect(status.data?.untracked).toContain("new-file.txt");

      // 2. Stage the new file
      const { execGit } = await import("../src/git/git-runner.js");
      await execGit(["add", "new-file.txt"], fixture.root);

      status = await executeGitStatus({}, fixture.root);
      expect(status.ok).toBe(true);
      expect(status.data?.untracked).not.toContain("new-file.txt");
      expect(status.data?.staged).toContainEqual({
        path: "new-file.txt",
        status: "added",
      });

      // 3. Unstaged modification
      await fs.appendFile(untrackedFile, "\nmore content", "utf8");
      status = await executeGitStatus({}, fixture.root);
      expect(status.ok).toBe(true);
      expect(status.data?.staged).toContainEqual({
        path: "new-file.txt",
        status: "added",
      });
      expect(status.data?.unstaged).toContainEqual({
        path: "new-file.txt",
        status: "modified",
      });
    });
  });

  describe("git_diff", () => {
    it("contract specifies R0 and concurrencySafe: true", () => {
      expect(gitDiffContract.name).toBe("git_diff");
      expect(gitDiffContract.risk).toBe("R0");
      expect(gitDiffContract.concurrencySafe).toBe(true);
    });

    it("handles non-git workspace gracefully", async () => {
      const res = await executeGitDiff({ base: "HEAD" }, nonGitDir);
      expect(res.ok).toBe(true);
      expect(res.data?.diff).toBe("");
      expect(res.data?.files).toHaveLength(0);
      expect(res.data?.truncated).toBe(false);
    });

    it("returns unified diff and file stat summary against HEAD", async () => {
      // Modify a file in fixture
      const testFile = path.join(fixture.root, "test.txt");
      await fs.writeFile(testFile, "line 1\nline 2\n", "utf8");

      const { execGit } = await import("../src/git/git-runner.js");
      await execGit(["add", "test.txt"], fixture.root);
      await execGit(["commit", "-m", "add test.txt"], fixture.root);

      // Make edit
      await fs.writeFile(testFile, "line 1\nline 2 modified\nline 3\n", "utf8");

      const res = await executeGitDiff({ base: "HEAD" }, fixture.root);
      expect(res.ok).toBe(true);
      expect(res.data?.diff).toContain("+line 2 modified");
      expect(res.data?.diff).toContain("+line 3");
      expect(res.data?.diff).toContain("-line 2");
      expect(res.data?.truncated).toBe(false);

      expect(res.data?.files).toContainEqual({
        path: "test.txt",
        added: 2,
        removed: 1,
      });
    });

    it("supports staged diff with base='staged'", async () => {
      const testFile = path.join(fixture.root, "staged-test.txt");
      await fs.writeFile(testFile, "initial\n", "utf8");

      const { execGit } = await import("../src/git/git-runner.js");
      await execGit(["add", "staged-test.txt"], fixture.root);

      const res = await executeGitDiff({ base: "staged" }, fixture.root);
      expect(res.ok).toBe(true);
      expect(res.data?.diff).toContain("+initial");
      expect(res.data?.files).toContainEqual({
        path: "staged-test.txt",
        added: 1,
        removed: 0,
      });
    });

    it("truncates diff when exceeding maxBytes and sets truncated flag", async () => {
      const bigFile = path.join(fixture.root, "big.txt");
      const lines = Array.from(
        { length: 50 },
        (_, i) => `line ${i} lorem ipsum dolor sit amet`,
      ).join("\n");
      await fs.writeFile(bigFile, lines, "utf8");

      const { execGit } = await import("../src/git/git-runner.js");
      await execGit(["add", "big.txt"], fixture.root);

      const res = await executeGitDiff({ base: "HEAD", maxBytes: 150 }, fixture.root);
      expect(res.ok).toBe(true);
      expect(res.data?.truncated).toBe(true);
      expect(res.data?.diff).toContain("diff truncated: exceeded maxBytes limit");
      expect(Buffer.byteLength(res.data?.diff ?? "", "utf8")).toBeLessThanOrEqual(500);
    });

    it("enforces workspace jail on paths", async () => {
      const res = await executeGitDiff(
        {
          base: "HEAD",
          paths: ["../outside.txt"],
        },
        fixture.root,
      );
      expect(res.ok).toBe(false);
      expect(res.error).toContain("Path traversal rejected");
    });
  });

  describe("git_log", () => {
    it("contract specifies R0 and concurrencySafe: true", () => {
      expect(gitLogContract.name).toBe("git_log");
      expect(gitLogContract.risk).toBe("R0");
      expect(gitLogContract.concurrencySafe).toBe(true);
    });

    it("returns commit history with sha, author, date, and subject", async () => {
      const res = await executeGitLog({ maxCount: 10 }, fixture.root);
      expect(res.ok).toBe(true);
      expect(res.data?.commits.length).toBeGreaterThanOrEqual(1);

      const first = res.data?.commits[0];
      expect(first).toBeDefined();
      expect(first?.sha).toMatch(/^[0-9a-f]{40}$/);
      expect(first?.author).toContain("Rylow Testkit");
      expect(first?.subject).toContain("initial commit");
      expect(first?.date).toBeTruthy();
    });

    it("respects maxCount parameter", async () => {
      const { execGit } = await import("../src/git/git-runner.js");
      for (let i = 1; i <= 3; i++) {
        const f = path.join(fixture.root, `file-${i}.txt`);
        await fs.writeFile(f, `content ${i}`, "utf8");
        await execGit(["add", `file-${i}.txt`], fixture.root);
        await execGit(["commit", "-m", `commit ${i}`], fixture.root);
      }

      const res = await executeGitLog({ maxCount: 2 }, fixture.root);
      expect(res.ok).toBe(true);
      expect(res.data?.commits).toHaveLength(2);
      expect(res.data?.commits[0]?.subject).toBe("commit 3");
      expect(res.data?.commits[1]?.subject).toBe("commit 2");
    });

    it("returns empty commits array for non-git directory", async () => {
      const res = await executeGitLog({}, nonGitDir);
      expect(res.ok).toBe(true);
      expect(res.data?.commits).toEqual([]);
    });

    it("enforces workspace path jail on path argument", async () => {
      const res = await executeGitLog({ path: "../../outside.txt" }, fixture.root);
      expect(res.ok).toBe(false);
      expect(res.error).toContain("Path traversal rejected");
    });
  });
});
