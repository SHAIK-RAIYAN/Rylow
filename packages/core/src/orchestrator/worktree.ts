import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Marker file Rylow writes at the root of every subagent worktree. */
const WORKTREE_MARKER = ".rylow-agent";

export interface WorktreeScope {
  write: boolean;
  files: string[];
}

export interface WorktreeMarker {
  agentId: string;
  sessionId?: string | undefined;
  baseSha: string;
  createdAt: string;
  scope?: WorktreeScope | undefined;
  /** Process that created the worktree; a dead pid marks a leaked worktree. */
  pid?: number | undefined;
}

/** A worktree older than this with no pid in its marker counts as leaked. */
const STALE_WORKTREE_MS = 24 * 60 * 60 * 1000;

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface CreateWorktreeOptions {
  agentId: string;
  sessionId?: string | undefined;
  baseSha?: string | undefined;
  worktreeDir?: string | undefined;
  scope?: WorktreeScope | undefined;
}

export interface WorktreeDetails {
  path: string;
  baseSha: string;
  branch?: string | undefined;
  head?: string | undefined;
  agentId?: string | undefined;
  sessionId?: string | undefined;
  createdAt?: string | undefined;
  scope?: WorktreeScope | undefined;
}

export interface WorktreeDiffResult {
  diff: string;
  files: Array<{
    path: string;
    added: number;
    removed: number;
  }>;
}

/**
 * Executes a git command safely with argument arrays.
 */
async function runGit(
  args: string[],
  cwd: string,
  extraEnv: Record<string, string> = {},
): Promise<{ stdout: string; stderr: string }> {
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    ...extraEnv,
  };
  const flags = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath="];
  return execFileAsync("git", [...flags, ...args], {
    cwd,
    env,
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });
}

/**
 * Manages isolated git worktrees for subagents.
 * Normative reference: ARCHITECTURE §7, MULTI_AGENT §8
 */
export class WorktreeManager {
  readonly workspaceRoot: string;
  readonly defaultBaseDir: string;

  constructor(workspaceRoot: string, customWorktreeDir?: string) {
    this.workspaceRoot = path.resolve(workspaceRoot);
    const repoName = path.basename(this.workspaceRoot);
    this.defaultBaseDir = customWorktreeDir
      ? path.resolve(customWorktreeDir)
      : path.resolve(this.workspaceRoot, "..", ".rylow-worktrees", repoName);
  }

  /**
   * Checks whether workspace is a valid git repository.
   */
  async isGitRepo(): Promise<boolean> {
    try {
      const { stdout } = await runGit(["rev-parse", "--is-inside-work-tree"], this.workspaceRoot);
      return stdout.trim() === "true";
    } catch {
      return false;
    }
  }

  /**
   * Resolves the HEAD commit or ref to a full commit SHA.
   */
  async resolveSha(ref = "HEAD"): Promise<string> {
    const { stdout } = await runGit(["rev-parse", ref], this.workspaceRoot);
    return stdout.trim();
  }

  /**
   * Commit that holds the workspace exactly as it is now: HEAD plus every uncommitted
   * and untracked (not ignored) file. A writer based on it sees the lead agent's
   * unsaved-to-git work, and its diff holds only its own changes. Built with a
   * throwaway index, so the user's index and working tree are never touched.
   * Returns HEAD itself when the tree is clean.
   */
  async snapshotWorkingTree(): Promise<string> {
    const head = await this.resolveSha("HEAD");
    const { stdout: status } = await runGit(
      ["status", "--porcelain", "--untracked-files=all"],
      this.workspaceRoot,
    );
    if (!status.trim()) return head;

    const tmpIndex = path.join(
      os.tmpdir(),
      `rylow-snapshot-index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    const env = {
      GIT_INDEX_FILE: tmpIndex,
      GIT_AUTHOR_NAME: "Rylow",
      GIT_AUTHOR_EMAIL: "rylow@localhost",
      GIT_COMMITTER_NAME: "Rylow",
      GIT_COMMITTER_EMAIL: "rylow@localhost",
    };
    try {
      await runGit(["read-tree", head], this.workspaceRoot, env);
      await runGit(
        ["add", "-A", "--", ".", `:(exclude)${WORKTREE_MARKER}`],
        this.workspaceRoot,
        env,
      );
      const { stdout: tree } = await runGit(["write-tree"], this.workspaceRoot, env);
      const { stdout: commit } = await runGit(
        [
          "commit-tree",
          tree.trim(),
          "-p",
          head,
          "-m",
          "rylow: working tree snapshot for a subagent",
        ],
        this.workspaceRoot,
        env,
      );
      return commit.trim();
    } finally {
      await fs.rm(tmpIndex, { force: true }).catch(() => {});
    }
  }

  /**
   * Creates an isolated worktree for a subagent and writes the `.rylow-agent` marker file.
   */
  async createWorktree(options: CreateWorktreeOptions): Promise<WorktreeDetails> {
    const isRepo = await this.isGitRepo();
    if (!isRepo) {
      throw new Error(
        "POLICY_DENIED: Cannot create git worktree: workspace is not a git repository.",
      );
    }

    const baseSha = options.baseSha
      ? await this.resolveSha(options.baseSha)
      : await this.snapshotWorkingTree();
    const baseDir = options.worktreeDir ? path.resolve(options.worktreeDir) : this.defaultBaseDir;
    const targetPath = path.resolve(baseDir, options.agentId);

    // Create container directory
    await fs.mkdir(path.dirname(targetPath), { recursive: true });

    // Clean existing if path exists
    try {
      await fs.access(targetPath);
      await this.removeWorktree(targetPath, options.agentId).catch(() => {});
    } catch {
      // doesn't exist yet
    }

    const branchName = `rylow/${options.agentId}`;

    // Add worktree
    try {
      await runGit(["worktree", "add", "-b", branchName, targetPath, baseSha], this.workspaceRoot);
    } catch {
      // If branch already exists, delete and re-try or detach
      await runGit(["branch", "-D", branchName], this.workspaceRoot).catch(() => {});
      try {
        await runGit(
          ["worktree", "add", "-b", branchName, targetPath, baseSha],
          this.workspaceRoot,
        );
      } catch {
        // Fallback: detach
        await runGit(["worktree", "add", "--detach", targetPath, baseSha], this.workspaceRoot);
      }
    }

    // Write .rylow-agent marker file
    const marker: WorktreeMarker = {
      agentId: options.agentId,
      sessionId: options.sessionId ?? "unknown",
      baseSha,
      createdAt: new Date().toISOString(),
      scope: options.scope ?? { write: true, files: [] },
      pid: process.pid,
    };

    await fs.writeFile(
      path.join(targetPath, ".rylow-agent"),
      JSON.stringify(marker, null, 2),
      "utf8",
    );

    return {
      path: targetPath,
      baseSha,
      branch: branchName,
      agentId: options.agentId,
      sessionId: options.sessionId,
      createdAt: marker.createdAt,
      scope: marker.scope,
    };
  }

  /**
   * Produces unified diff and file stat summary between the worktree and its base commit.
   */
  async getWorktreeDiff(worktreePath: string, baseSha?: string): Promise<WorktreeDiffResult> {
    let resolvedBase = baseSha;
    if (!resolvedBase) {
      try {
        const markerRaw = await fs.readFile(path.join(worktreePath, ".rylow-agent"), "utf8");
        const marker: WorktreeMarker = JSON.parse(markerRaw);
        resolvedBase = marker.baseSha;
      } catch {
        resolvedBase = "HEAD";
      }
    }

    // Stage everything first: plain `git diff <base>` leaves out files the subagent created.
    // The marker file is Rylow's own bookkeeping, never part of the subagent's work.
    const pathspec = ["--", ".", `:(exclude)${WORKTREE_MARKER}`];
    await runGit(["add", "-A", ...pathspec], worktreePath);
    const [{ stdout: diff }, { stdout: numstat }] = await Promise.all([
      runGit(
        [
          "-c",
          "core.quotepath=false",
          "diff",
          "--cached",
          "--no-renames",
          resolvedBase,
          "--binary",
          ...pathspec,
        ],
        worktreePath,
      ),
      runGit(
        [
          "-c",
          "core.quotepath=false",
          "diff",
          "--cached",
          "--no-renames",
          resolvedBase,
          "--numstat",
          ...pathspec,
        ],
        worktreePath,
      ),
    ]);

    const files: Array<{ path: string; added: number; removed: number }> = [];
    for (const line of numstat.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [addedStr, removedStr, ...rest] = line.split("\t");
      const filePath = rest.join("\t");
      if (filePath) {
        files.push({
          path: filePath,
          added: Number.parseInt(addedStr || "0", 10) || 0,
          removed: Number.parseInt(removedStr || "0", 10) || 0,
        });
      }
    }

    return { diff, files };
  }

  /**
   * Rebases the writer's changes (committed first) onto a fresh snapshot of the current
   * workspace, so changes made to the main tree since the writer started become its base.
   * On a conflict the rebase is aborted and the worktree is left as it was.
   */
  async rebaseOntoCurrent(
    worktreePath: string,
  ): Promise<
    | { ok: true; diff: string; files: string[]; newBase: string }
    | { ok: false; conflict: boolean; error: string }
  > {
    const marker = await this.readMarker(worktreePath);
    const oldBase = marker?.baseSha;
    if (!oldBase) return { ok: false, conflict: false, error: "no base commit recorded" };
    const env = {
      GIT_AUTHOR_NAME: "Rylow",
      GIT_AUTHOR_EMAIL: "rylow@localhost",
      GIT_COMMITTER_NAME: "Rylow",
      GIT_COMMITTER_EMAIL: "rylow@localhost",
    };
    const newBase = await this.snapshotWorkingTree();
    await runGit(["add", "-A", "--", ".", `:(exclude)${WORKTREE_MARKER}`], worktreePath);
    await runGit(
      ["commit", "--allow-empty", "--no-verify", "--no-gpg-sign", "-m", "rylow: subagent work"],
      worktreePath,
      env,
    );
    try {
      await runGit(["rebase", "--onto", newBase, oldBase], worktreePath, env);
    } catch (err) {
      await runGit(["rebase", "--abort"], worktreePath, env).catch(() => {});
      return { ok: false, conflict: true, error: err instanceof Error ? err.message : String(err) };
    }
    const pathspec = ["--", ".", `:(exclude)${WORKTREE_MARKER}`];
    const flags = ["-c", "core.quotepath=false", "diff", "--no-renames", newBase, "HEAD"];
    const [{ stdout: diff }, { stdout: names }] = await Promise.all([
      runGit([...flags, "--binary", ...pathspec], worktreePath),
      runGit([...flags, "--name-only", ...pathspec], worktreePath),
    ]);
    return {
      ok: true,
      diff,
      files: names.split(/\r?\n/).filter((f) => f.trim().length > 0),
      newBase,
    };
  }

  /**
   * Removes a worktree and deletes its temporary branch.
   */
  async removeWorktree(worktreePath: string, agentId?: string): Promise<void> {
    try {
      await runGit(["worktree", "remove", "--force", worktreePath], this.workspaceRoot);
    } catch {
      // git worktree remove might fail if directory was partially deleted
    }

    if (agentId) {
      await runGit(["branch", "-D", `rylow/${agentId}`], this.workspaceRoot).catch(() => {});
    }

    // Clean remaining files on disk
    await fs.rm(worktreePath, { recursive: true, force: true }).catch(() => {});
  }

  /**
   * Lists all git worktrees and extracts Rylow marker metadata.
   */
  async listWorktrees(): Promise<WorktreeDetails[]> {
    const isRepo = await this.isGitRepo();
    if (!isRepo) return [];

    const { stdout } = await runGit(["worktree", "list", "--porcelain"], this.workspaceRoot);
    const blocks = stdout.trim().split(/\r?\n\r?\n/);
    const list: WorktreeDetails[] = [];

    for (const block of blocks) {
      if (!block.trim()) continue;
      const lines = block.split(/\r?\n/);
      let wtPath = "";
      let head = "";
      let branch = "";

      for (const line of lines) {
        if (line.startsWith("worktree ")) wtPath = line.slice(9).trim();
        else if (line.startsWith("HEAD ")) head = line.slice(5).trim();
        else if (line.startsWith("branch ")) branch = line.slice(7).trim();
      }

      if (!wtPath) continue;

      let marker: Partial<WorktreeMarker> = {};
      try {
        const markerRaw = await fs.readFile(path.join(wtPath, ".rylow-agent"), "utf8");
        marker = JSON.parse(markerRaw);
      } catch {
        // Not a Rylow worktree or marker removed
      }

      list.push({
        path: wtPath,
        head,
        branch: branch || undefined,
        agentId: marker.agentId,
        sessionId: marker.sessionId,
        baseSha: marker.baseSha || head,
        createdAt: marker.createdAt,
        scope: marker.scope,
      });
    }

    return list;
  }

  /**
   * Removes worktrees leaked by a crashed or killed run: git's own stale entries, folders
   * Rylow made that git no longer knows, and registered worktrees whose creator process is
   * gone (or, without a pid in the marker, that are over a day old). Worktrees of a live
   * process, and ids in `keep`, are never touched. Returns how many were removed.
   */
  async pruneWorktrees(keep: ReadonlySet<string> = new Set()): Promise<number> {
    const isRepo = await this.isGitRepo();
    if (!isRepo) return 0;

    await runGit(["worktree", "prune"], this.workspaceRoot).catch(() => {});

    let cleaned = 0;
    try {
      const active = await this.listWorktrees();
      const base = path.resolve(this.defaultBaseDir);
      for (const wt of active) {
        const wtPath = path.resolve(wt.path);
        if (!wtPath.startsWith(base + path.sep) || !wt.agentId || keep.has(wt.agentId)) continue;
        const marker = await this.readMarker(wtPath);
        if (!marker) continue;
        const age = Date.now() - Date.parse(marker.createdAt ?? "");
        const leaked =
          marker.pid !== undefined
            ? marker.pid !== process.pid && !pidAlive(marker.pid)
            : Number.isNaN(age) || age > STALE_WORKTREE_MS;
        if (leaked) {
          await this.removeWorktree(wtPath, wt.agentId);
          cleaned++;
        }
      }

      const activeSet = new Set(active.map((w) => path.resolve(w.path)));
      const entries = await fs.readdir(this.defaultBaseDir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        const subPath = path.resolve(this.defaultBaseDir, ent.name);
        if (activeSet.has(subPath) || keep.has(ent.name)) continue;
        if (await this.readMarker(subPath)) {
          await fs.rm(subPath, { recursive: true, force: true });
          await runGit(["branch", "-D", `rylow/${ent.name}`], this.workspaceRoot).catch(() => {});
          cleaned++;
        }
      }
    } catch {
      // defaultBaseDir may not exist yet
    }

    return cleaned;
  }

  private async readMarker(worktreePath: string): Promise<Partial<WorktreeMarker> | undefined> {
    try {
      return JSON.parse(
        await fs.readFile(path.join(worktreePath, WORKTREE_MARKER), "utf8"),
      ) as Partial<WorktreeMarker>;
    } catch {
      return undefined;
    }
  }
}
