import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { generateCheckpointId } from "@rylow/protocol";
import { moveToTrash } from "@rylow/sandbox";

const execFileAsync = promisify(execFile);

/** A shadow-repo index.lock older than this is treated as left behind by a crash. */
const STALE_LOCK_MS = 60_000;

export interface CheckpointRecord {
  id: string;
  gitCommitSha: string;
  ts: string;
  reason?: "pre-write" | "session-base" | "pre-restore" | "user" | undefined;
  description?: string | undefined;
  filesChanged?: string[] | undefined;
}

export interface CheckpointManagerOptions {
  workspaceRoot: string;
  projectId?: string | undefined;
  checkpointsDir?: string | undefined;
  maxFileMB?: number | undefined;
  maxSizeMB?: number | undefined;
  retentionDays?: number | undefined;
}

export interface CheckpointRestoreResult {
  checkpointId: string;
  gitCommitSha: string;
  restoredFiles: string[];
  removedFiles: string[];
  skippedExternal: string[];
}

export class CheckpointManager {
  readonly workspaceRoot: string;
  readonly shadowGitDir: string;
  readonly maxFileMB: number;
  readonly maxSizeMB: number;
  readonly retentionDays: number;
  private initialized = false;
  private records: CheckpointRecord[] = [];

  constructor(options: CheckpointManagerOptions) {
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    const pid = options.projectId || "default";
    const homeRylow = process.env.RYLOW_HOME || path.join(os.homedir(), ".rylow");
    this.shadowGitDir = options.checkpointsDir
      ? path.resolve(options.checkpointsDir)
      : path.join(homeRylow, "checkpoints", `${pid}.git`);
    this.maxFileMB = options.maxFileMB ?? 10;
    this.maxSizeMB = options.maxSizeMB ?? 2048;
    this.retentionDays = options.retentionDays ?? 30;
  }

  private async execGit(args: string[]): Promise<string> {
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "Rylow Checkpoint",
      GIT_AUTHOR_EMAIL: "checkpoint@rylow.local",
      GIT_COMMITTER_NAME: "Rylow Checkpoint",
      GIT_COMMITTER_EMAIL: "checkpoint@rylow.local",
    };
    try {
      const { stdout } = await execFileAsync("git", args, {
        env,
        maxBuffer: 20 * 1024 * 1024,
      });
      return stdout;
    } catch (err: unknown) {
      const execErr = err as { message?: string; stderr?: string; stdout?: string };
      throw new Error(
        `Git command failed (git ${args.join(" ")}): ${execErr.stderr || execErr.message || String(err)}`,
      );
    }
  }

  /**
   * Initializes the shadow bare git repository with proper config and exclusions.
   */
  async init(): Promise<void> {
    if (this.initialized) return;

    await fs.mkdir(this.shadowGitDir, { recursive: true });

    // Initialize bare git repository if not already initialized
    const headFile = path.join(this.shadowGitDir, "HEAD");
    if (!existsSync(headFile)) {
      await this.execGit(["init", "--bare", this.shadowGitDir]);
    }

    // Configure repository to allow worktree operations. Instead of three `git config`
    // spawns (slow on Windows), append one [core] section: git applies the last value of a
    // repeated key. Skipped when an earlier run already wrote the settings.
    const configPath = path.join(this.shadowGitDir, "config");
    const config = await fs.readFile(configPath, "utf8").catch(() => "");
    const lastValue = (key: string) =>
      [...config.matchAll(new RegExp(`^\\s*${key}\\s*=\\s*(\\S+)\\s*$`, "gim"))].pop()?.[1];
    if (["bare", "autocrlf", "filemode"].some((key) => lastValue(key) !== "false")) {
      const sep = config === "" || config.endsWith("\n") ? "" : "\n";
      await fs.appendFile(
        configPath,
        `${sep}[core]\n\tbare = false\n\tautocrlf = false\n\tfilemode = false\n`,
        "utf8",
      );
    }

    // Setup shadow repo ignore rules (never touch user's .git or .rylow internals)
    const excludePath = path.join(this.shadowGitDir, "info", "exclude");
    const defaultExcludes = [
      ".git",
      ".rylow",
      "node_modules",
      "dist",
      ".env",
      ".env.*",
      "*.key",
      "*.pem",
    ];

    const relShadow = path.relative(this.workspaceRoot, this.shadowGitDir).replace(/\\/g, "/");
    if (!relShadow.startsWith("..") && !path.isAbsolute(relShadow)) {
      defaultExcludes.push(relShadow, `${relShadow}/**`);
    }

    await fs.mkdir(path.dirname(excludePath), { recursive: true });
    await fs.writeFile(excludePath, `${defaultExcludes.join("\n")}\n`, "utf8");

    this.initialized = true;
  }

  /**
   * Removes a shadow-repo index.lock left by a crashed git process. A lock
   * younger than STALE_LOCK_MS may belong to a git command still running
   * (another Rylow process), so it is left alone.
   */
  private async clearLockIfPresent(): Promise<void> {
    const lockFile = path.join(this.shadowGitDir, "index.lock");
    let ageMs: number;
    try {
      ageMs = Date.now() - (await fs.stat(lockFile)).mtimeMs;
    } catch {
      return; // no lock
    }
    if (ageMs > STALE_LOCK_MS) {
      await fs.rm(lockFile, { force: true });
    }
  }

  /**
   * Creates a snapshot checkpoint of the workspace in the shadow git repository.
   */
  async createCheckpoint(options?: {
    reason?: "pre-write" | "session-base" | "pre-restore" | "user";
    description?: string;
    extraPaths?: string[];
  }): Promise<CheckpointRecord> {
    await this.init();
    await this.clearLockIfPresent();

    const id = generateCheckpointId();
    const ts = new Date().toISOString();
    const reason = options?.reason ?? "pre-write";
    const desc = options?.description ?? `${reason} snapshot`;

    // 1. Stage all tracked/untracked eligible files
    await this.execGit([
      "--git-dir",
      this.shadowGitDir,
      "--work-tree",
      this.workspaceRoot,
      "add",
      "-A",
    ]);

    // 2. Explicitly add extra paths if specified
    if (options?.extraPaths && options.extraPaths.length > 0) {
      const addForced = (paths: string[]) =>
        this.execGit([
          "--git-dir",
          this.shadowGitDir,
          "--work-tree",
          this.workspaceRoot,
          "add",
          "-f",
          "--",
          ...paths,
        ]);
      // One git call for all paths; only if that fails, retry each path on its own so a
      // single unaddable path does not drop the others.
      try {
        await addForced(options.extraPaths);
      } catch {
        for (const p of options.extraPaths) {
          await addForced([p]).catch(() => undefined); // path cannot be added: skip it
        }
      }
    }

    // 3. Commit snapshot
    const commitMsg = `[Rylow Checkpoint] ${id} (${reason}): ${desc}`;
    await this.execGit([
      "--git-dir",
      this.shadowGitDir,
      "--work-tree",
      this.workspaceRoot,
      "commit",
      "--allow-empty",
      "-m",
      commitMsg,
    ]);

    // 4. SHA, parents and changed files in one git call. The root commit reports no
    // changed files; --no-renames lists both sides of a rename, like diff-tree.
    const logOut = await this.execGit([
      "--git-dir",
      this.shadowGitDir,
      "log",
      "-1",
      "--no-renames",
      "--name-only",
      "--format=%H%x00%P%x00",
      "HEAD",
    ]);
    const [sha = "", parents = "", names = ""] = logOut.split("\0");
    const filesChanged = parents.trim()
      ? names
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    const record: CheckpointRecord = {
      id,
      gitCommitSha: sha,
      ts,
      reason,
      description: desc,
      filesChanged,
    };

    this.records.push(record);
    return record;
  }

  /**
   * Restores the workspace files to a previous checkpoint.
   */
  async restoreCheckpoint(
    checkpointIdOrSha: string,
    _options?: { allowExternalOverwrite?: boolean },
  ): Promise<CheckpointRestoreResult> {
    await this.init();

    // Resolve target commit SHA
    let targetSha = checkpointIdOrSha;
    const match = this.records.find(
      (r) => r.id === checkpointIdOrSha || r.gitCommitSha.startsWith(checkpointIdOrSha),
    );
    if (match) {
      targetSha = match.gitCommitSha;
    }

    // Verify target commit exists in git
    try {
      targetSha = (
        await this.execGit(["--git-dir", this.shadowGitDir, "rev-parse", "--verify", targetSha])
      ).trim();
    } catch {
      throw new Error(`Checkpoint target not found: ${checkpointIdOrSha}`);
    }

    // Step 1: Create a pre-restore checkpoint so restore itself can be undone
    await this.createCheckpoint({
      reason: "pre-restore",
      description: `Pre-restore snapshot before reverting to ${checkpointIdOrSha}`,
    });

    // Step 2: Compute diff between target commit and current HEAD
    const diffStatus = await this.execGit([
      "--git-dir",
      this.shadowGitDir,
      "diff",
      "--name-status",
      targetSha,
      "HEAD",
    ]);

    const addedFiles: string[] = [];
    const restoredFiles: string[] = [];

    for (const line of diffStatus.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split(/\t+/);
      const status = parts[0];
      const filePath = parts[1];
      if (!status || !filePath) continue;

      if (status.startsWith("A")) {
        // File was added after target commit; needs to be removed/trashed on restore
        addedFiles.push(filePath);
      } else {
        // Modified or deleted; will be restored by checkout
        restoredFiles.push(filePath);
      }
    }

    // Step 3: Checkout tracked files to target commit
    await this.clearLockIfPresent();
    await this.execGit([
      "--git-dir",
      this.shadowGitDir,
      "--work-tree",
      this.workspaceRoot,
      "checkout",
      targetSha,
      "--",
      ".",
    ]);

    // Step 4: Handle files added since target commit -> move to .rylow/trash/
    const removedFiles: string[] = [];

    for (const relPath of addedFiles) {
      const fullPath = path.join(this.workspaceRoot, relPath);
      if (existsSync(fullPath)) {
        try {
          await moveToTrash(this.workspaceRoot, fullPath);
          removedFiles.push(relPath);
        } catch {
          await fs.rm(fullPath, { force: true, recursive: true });
          removedFiles.push(relPath);
        }
      }
    }

    const checkpointId = match?.id ?? `cp_${targetSha.slice(0, 10)}`;

    return {
      checkpointId,
      gitCommitSha: targetSha,
      restoredFiles,
      removedFiles,
      skippedExternal: [],
    };
  }

  /**
   * Lists all checkpoints recorded for this workspace.
   */
  async listCheckpoints(): Promise<CheckpointRecord[]> {
    await this.init();
    if (this.records.length > 0) {
      return [...this.records];
    }

    // Fall back to reading git log if records not in memory
    try {
      const logOut = await this.execGit([
        "--git-dir",
        this.shadowGitDir,
        "log",
        "--format=%H%x00%aI%x00%s",
      ]);

      const loaded: CheckpointRecord[] = [];
      for (const line of logOut.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [sha, ts, subject] = line.split("\0");
        if (!sha || !ts || !subject) continue;

        // Parse subject: [Rylow Checkpoint] <id> (<reason>): <desc>
        const match = subject.match(/\[Rylow Checkpoint\]\s+(\S+)(?:\s+\((\S+)\))?:\s*(.*)/);
        const id = match?.[1] ?? `cp_${sha.slice(0, 10)}`;
        const reason = (match?.[2] as CheckpointRecord["reason"]) ?? "user";
        const description = match?.[3] ?? subject;

        loaded.push({
          id,
          gitCommitSha: sha,
          ts,
          reason,
          description,
        });
      }

      this.records = loaded.reverse();
      return [...this.records];
    } catch {
      return [];
    }
  }

  /**
   * Generates a diff between two checkpoint commits or between a checkpoint and current HEAD.
   */
  async getDiff(fromSha: string, toSha?: string): Promise<string> {
    await this.init();
    const target = toSha ?? "HEAD";
    return await this.execGit(["--git-dir", this.shadowGitDir, "diff", fromSha, target]);
  }

  /**
   * Drops checkpoints older than retentionDays (the newest one is always kept) and frees
   * their objects. The history is cut with a shallow boundary, so the commit ids of the
   * checkpoints that stay do not change.
   */
  async prune(): Promise<void> {
    // Nothing to prune before the first checkpoint: do not create the shadow repository just for this.
    if (!(await fs.stat(this.shadowGitDir).catch(() => null))) return;
    await this.init();
    try {
      const out = await this.execGit(["--git-dir", this.shadowGitDir, "log", "--format=%H %ct"]);
      const commits = out
        .split(/\r?\n/)
        .map((l) => l.trim().split(" "))
        .filter((p): p is [string, string] => p.length === 2 && Boolean(p[0]))
        .map(([sha, ct]) => ({ sha, ts: Number(ct) * 1000 })); // newest first
      const cutoff = Date.now() - this.retentionDays * 86_400_000;
      if (commits.length > 1 && commits[0]) {
        // Oldest commit still inside the window, or the newest one when all are older.
        const inWindow = commits.filter((c) => c.ts >= cutoff);
        const boundary = inWindow[inWindow.length - 1] ?? commits[0];
        if (boundary.sha !== commits[commits.length - 1]?.sha) {
          const shallowFile = path.join(this.shadowGitDir, "shallow");
          const known = await fs.readFile(shallowFile, "utf8").catch(() => "");
          if (!known.split(/\r?\n/).includes(boundary.sha)) {
            await fs.writeFile(shallowFile, `${known}${boundary.sha}\n`, "utf8");
          }
          this.records = [];
        }
      }
      await this.execGit([
        "--git-dir",
        this.shadowGitDir,
        "reflog",
        "expire",
        "--expire=now",
        "--all",
      ]);
      await this.execGit(["--git-dir", this.shadowGitDir, "gc", "--prune=now", "--quiet"]);
    } catch {
      // pruning is best effort
    }
  }
}
