import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { currentGitBranch } from "../src/context/system-prompt.js";

describe("currentGitBranch reads .git/HEAD (P12-T06)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-branch-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  it("matches git for a branch, a subfolder, a detached head and a worktree", async () => {
    const git = (...a: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], {
        cwd: dir,
        stdio: "pipe",
      })
        .toString()
        .trim();
    expect(await currentGitBranch(dir)).toBeUndefined();
    git("init", "-q", "-b", "feat/x");
    git("commit", "-q", "--allow-empty", "-m", "i");
    expect(await currentGitBranch(dir)).toBe("feat/x");
    await fs.mkdir(path.join(dir, "sub", "deeper"), { recursive: true });
    expect(await currentGitBranch(path.join(dir, "sub", "deeper"))).toBe("feat/x");
    const wt = path.join(dir, "wt");
    git("worktree", "add", "-q", "-b", "other", wt);
    expect(await currentGitBranch(wt)).toBe("other");
    git("checkout", "-q", "--detach");
    expect(await currentGitBranch(dir)).toBe(git("rev-parse", "--abbrev-ref", "HEAD"));
  });
});
