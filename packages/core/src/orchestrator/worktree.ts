import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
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
async function runGit(args: string[], cwd: string): Promise<{ stdout: string; stderr: string }> {
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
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
      : await this.resolveSha("HEAD");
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
      runGit(["diff", "--cached", resolvedBase, "--binary", ...pathspec], worktreePath),
      runGit(
        ["-c", "core.quotepath=false", "diff", "--cached", resolvedBase, "--numstat", ...pathspec],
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
   * Prunes orphaned worktrees and cleans leftover `.rylow-agent` directories.
   */
  async pruneWorktrees(): Promise<number> {
    const isRepo = await this.isGitRepo();
    if (!isRepo) return 0;

    await runGit(["worktree", "prune"], this.workspaceRoot).catch(() => {});

    let cleaned = 0;
    try {
      const activeWorktrees = await this.listWorktrees();
      const activeSet = new Set(activeWorktrees.map((w) => path.resolve(w.path)));

      const entries = await fs.readdir(this.defaultBaseDir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        const subPath = path.resolve(this.defaultBaseDir, ent.name);
        if (!activeSet.has(subPath)) {
          try {
            await fs.access(path.join(subPath, ".rylow-agent"));
            await fs.rm(subPath, { recursive: true, force: true });
            cleaned++;
          } catch {
            // Not our directory
          }
        }
      }
    } catch {
      // defaultBaseDir may not exist yet
    }

    return cleaned;
  }
}
