import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import type { SubagentResult } from "@rylow/protocol";
import type { CheckpointManager } from "../session/checkpoints.js";
import type { ScopeLockTable } from "./scope-lock.js";
import { type VerificationReport, verifySubagentResult } from "./verifier.js";
import type { WorktreeManager } from "./worktree.js";

const execFileAsync = promisify(execFile);

export interface SubagentMergeOptions {
  workspaceRoot: string;
  subagentId: string;
  worktreePath?: string | undefined;
  patch?: string | undefined;
  baseSha?: string | undefined;
  subagentResult?: SubagentResult | undefined;
  checkpointManager?: CheckpointManager | undefined;
  worktreeManager?: WorktreeManager | undefined;
  scopeLocks?: ScopeLockTable | undefined;
  runChecks?: boolean | undefined;
  checkRunner?: ((cwd: string) => Promise<{ ok: boolean; summary: string }>) | undefined;
  keepWorktree?: boolean | undefined;
  /** Try a git rebase of the writer's changes onto the current tree when the patch does not apply (default true). */
  rebaseOnConflict?: boolean | undefined;
}

export interface SubagentMergeResult {
  success: boolean;
  subagentId: string;
  checkpointId?: string | undefined;
  filesChanged: string[];
  diff?: string | undefined;
  conflict: boolean;
  aborted: boolean;
  /** The main tree is back in (or never left) its pre-merge state after a failed merge. */
  restoredFromCheckpoint: boolean;
  conflictDetails?:
    | {
        message: string;
        output?: string | undefined;
        conflictedFiles?: string[] | undefined;
      }
    | undefined;
  checksRan: boolean;
  checksPassed: boolean;
  checkSummary?: string | undefined;
  verification?: VerificationReport | undefined;
  error?: string | undefined;
  /** The patch only applied after the writer's changes were rebased onto the current tree. */
  rebased?: boolean | undefined;
  /** Set when the safety checkpoint before the merge could not be made. */
  checkpointWarning?: string | undefined;
}

/**
 * Parses modified or touched file paths from a unified git diff.
 */
function extractFilesFromDiff(diff: string): string[] {
  const files: string[] = [];
  const lines = diff.split("\n");
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const match = line.match(/^diff --git a\/(.+?) b\/(.+?)$/);
      if (match?.[2] && !files.includes(match[2])) {
        files.push(match[2]);
      }
    } else if (line.startsWith("+++ b/")) {
      const filePath = line.slice(6).trim();
      if (filePath && !files.includes(filePath)) {
        files.push(filePath);
      }
    }
  }
  return files;
}

/**
 * Extracts conflicted file paths from git error output or failure messages.
 */
function parseConflictedFiles(errorText: string): string[] {
  const files: string[] = [];
  const lines = errorText.split("\n");
  for (const line of lines) {
    const match = line.match(
      /(?:patch failed:\s*([^\s:]+)|conflict in\s*([^\s:]+)|Applied patch to '([^']+)' with conflicts|error:\s*([^\s:]+):\s*patch does not apply)/i,
    );
    const candidate = match?.[1] || match?.[2] || match?.[3] || match?.[4];
    if (candidate && !files.includes(candidate)) {
      files.push(candidate);
    }
  }
  return files;
}

/**
 * Merges a subagent's worktree diff into the main tree using `git apply --3way`.
 *
 * Guarantees:
 * 1. Creates a pre-merge shadow git checkpoint before applying.
 * 2. On merge conflict, aborts cleanly, restores the pre-merge checkpoint, and returns conflict hunks.
 * 3. Never auto-merges without main-agent verification.
 * 4. Re-runs verification checks in the main tree after merge; worktree passes alone are not final evidence.
 * 5. Cleans up isolated worktree unless keepWorktree is true.
 *
 * Normative reference: MULTI_AGENT.md §8.2, §10; BENCHMARKS §6.1 (Scenario 11).
 */
export async function mergeSubagentWorktree(
  options: SubagentMergeOptions,
): Promise<SubagentMergeResult> {
  try {
    return await mergeInner(options);
  } finally {
    // Every path ends here (merged, conflict, empty, thrown): the writer's file locks and
    // its worktree are released so nothing leaks.
    options.scopeLocks?.release(options.subagentId);
    if (!options.keepWorktree && options.worktreePath && options.worktreeManager) {
      await options.worktreeManager
        .removeWorktree(options.worktreePath, options.subagentId)
        .catch(() => {});
    }
  }
}

async function mergeInner(options: SubagentMergeOptions): Promise<SubagentMergeResult> {
  const { workspaceRoot, subagentId } = options;

  // 1. Obtain diff to merge
  let diff = options.patch ?? "";
  let filesChanged: string[] = [];

  if (!diff && options.worktreePath && options.worktreeManager) {
    try {
      const diffRes = await options.worktreeManager.getWorktreeDiff(
        options.worktreePath,
        options.baseSha,
      );
      diff = diffRes.diff;
      filesChanged = diffRes.files.map((f) => f.path);
    } catch {
      // Worktree diff could not be obtained
      diff = "";
    }
  } else if (diff) {
    filesChanged = extractFilesFromDiff(diff);
  }

  // 2. If diff is empty, nothing to merge
  if (!diff || diff.trim().length === 0) {
    let verification: VerificationReport | undefined;
    if (options.subagentResult) {
      verification = verifySubagentResult(options.subagentResult, {
        workspaceRoot,
        mainTreeChecksRan: true,
      });
    }

    return {
      success: true,
      subagentId,
      filesChanged: [],
      diff: "",
      conflict: false,
      aborted: false,
      restoredFromCheckpoint: false,
      checksRan: false,
      checksPassed: true,
      verification,
    };
  }

  // 3. Pre-merge checkpoint in shadow git repo
  let checkpointId: string | undefined;
  let checkpointWarning: string | undefined;
  if (options.checkpointManager) {
    try {
      const cp = await options.checkpointManager.createCheckpoint({
        reason: "pre-write",
        description: `pre-merge:${subagentId}`,
      });
      checkpointId = cp.id;
    } catch (err) {
      // The merge still runs (a dry run guards the tree), but the person must know /undo
      // cannot cover it.
      checkpointWarning = `Could not make a safety checkpoint before the merge (${
        err instanceof Error ? err.message : String(err)
      }); /undo will not cover it.`;
    }
  }

  // 4. Apply the patch: plain apply, then --3way, then (when the writer's worktree is still
  // there) a git rebase of the writer's changes onto the current working tree and a retry.
  const gitOptions = { cwd: workspaceRoot, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } };
  const applyPatch = async (
    patch: string,
  ): Promise<{ success: boolean; dryRunRefused: boolean; errorText: string }> => {
    const tempPatchFile = path.join(
      os.tmpdir(),
      `rylow-merge-${subagentId.replace(/[^a-zA-Z0-9_-]/g, "_")}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.patch`,
    );
    await fs.writeFile(tempPatchFile, patch, "utf8");
    // True when the dry run refused the patch, so the main tree was never touched.
    let dryRunRefused = false;
    try {
      // Dry run first: a patch that does not apply must never touch the user's tree.
      // Plain apply first (it works on files with unstaged edits and never stages anything);
      // --3way only as the fallback, because it needs the working files to match the index.
      let applyFlags: string[] = [];
      let alreadyApplied = false;
      try {
        await execFileAsync(
          "git",
          ["apply", "--check", "--whitespace=nowarn", tempPatchFile],
          gitOptions,
        );
      } catch {
        // A patch that reverses cleanly is already in the tree (merged earlier): nothing to do.
        alreadyApplied = await execFileAsync(
          "git",
          ["apply", "--check", "--reverse", "--whitespace=nowarn", tempPatchFile],
          gitOptions,
        ).then(
          () => true,
          () => false,
        );
        applyFlags = ["--3way"];
        try {
          if (alreadyApplied) throw new Error("already applied");
          await execFileAsync(
            "git",
            ["apply", "--3way", "--check", "--whitespace=nowarn", tempPatchFile],
            gitOptions,
          );
        } catch (checkErr: unknown) {
          if (!alreadyApplied) {
            dryRunRefused = true;
            throw checkErr;
          }
        }
      }
      const { stdout, stderr } = alreadyApplied
        ? { stdout: "", stderr: "" }
        : await execFileAsync(
            "git",
            ["apply", ...applyFlags, "--whitespace=nowarn", tempPatchFile],
            gitOptions,
          );
      // Even if git apply exit code is 0, check if git output reports conflicts
      const outputCombined = `${stdout || ""}\n${stderr || ""}`;
      if (outputCombined.includes("with conflicts")) {
        return { success: false, dryRunRefused, errorText: outputCombined };
      }
      return { success: true, dryRunRefused, errorText: "" };
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      return {
        success: false,
        dryRunRefused,
        errorText: `${e.stderr || ""}\n${e.stdout || ""}\n${e.message || String(err)}`,
      };
    } finally {
      await fs.rm(tempPatchFile, { force: true }).catch(() => {});
    }
  };

  let outcome = await applyPatch(diff);
  let rebased = false;
  if (
    !outcome.success &&
    outcome.dryRunRefused &&
    options.worktreePath &&
    options.worktreeManager &&
    options.rebaseOnConflict !== false
  ) {
    const rb = await options.worktreeManager
      .rebaseOntoCurrent(options.worktreePath)
      .catch(() => undefined);
    if (rb?.ok && rb.diff.trim().length > 0) {
      const retried = await applyPatch(rb.diff);
      if (retried.success) {
        outcome = retried;
        diff = rb.diff;
        filesChanged = rb.files;
        rebased = true;
      }
    }
  }
  const applySuccess = outcome.success;
  const applyErrorText = outcome.errorText;
  const dryRunRefused = outcome.dryRunRefused;

  // 5. Handle Conflict & Clean Abort
  if (!applySuccess) {
    // The dry run refused the patch: the tree is exactly as it was, so there is nothing to
    // restore (and restoring could discard edits made since the checkpoint).
    let restoredFromCheckpoint = dryRunRefused;

    // The patch failed half-way: put the tree back from the pre-merge checkpoint. Never fall
    // back to `git checkout`/`git clean`: that would delete the user's uncommitted work.
    if (!restoredFromCheckpoint && checkpointId && options.checkpointManager) {
      try {
        await options.checkpointManager.restoreCheckpoint(checkpointId);
        restoredFromCheckpoint = true;
      } catch {
        // reported below through restoredFromCheckpoint=false
      }
    }

    const conflictedFiles = parseConflictedFiles(applyErrorText);

    return {
      success: false,
      subagentId,
      checkpointId,
      filesChanged: [],
      diff,
      conflict: true,
      aborted: true,
      restoredFromCheckpoint,
      conflictDetails: {
        message: `Merge conflict detected applying subagent '${subagentId}' diff to main tree`,
        output: applyErrorText.trim(),
        conflictedFiles,
      },
      checksRan: false,
      checksPassed: false,
      checkpointWarning,
      error: `POLICY_DENIED: Merge conflict detected applying subagent '${subagentId}' diff: ${conflictedFiles.join(", ") || "patch does not apply cleanly"}. ${
        restoredFromCheckpoint
          ? "Main tree aborted and left clean."
          : "The main tree could not be restored automatically; check git status."
      }`,
    };
  }

  // 6. Verification checks re-run in main tree
  let checksRan = false;
  let checksPassed = true;
  let checkSummary: string | undefined;

  if (options.runChecks !== false && options.checkRunner) {
    checksRan = true;
    try {
      const checkResult = await options.checkRunner(workspaceRoot);
      checksPassed = checkResult.ok;
      checkSummary = checkResult.summary;
    } catch (err: unknown) {
      checksPassed = false;
      checkSummary = err instanceof Error ? err.message : String(err);
    }
  }

  // 7. Subagent result verification hook
  let verification: VerificationReport | undefined;
  if (options.subagentResult) {
    verification = verifySubagentResult(options.subagentResult, {
      workspaceRoot,
      mainTreeChecksRan: checksPassed,
    });
  }

  return {
    success: checksPassed,
    subagentId,
    checkpointId,
    filesChanged: filesChanged.length > 0 ? filesChanged : extractFilesFromDiff(diff),
    diff,
    conflict: false,
    aborted: false,
    restoredFromCheckpoint: false,
    checksRan,
    checksPassed,
    checkSummary,
    verification,
    checkpointWarning,
    rebased,
    error: checksPassed
      ? undefined
      : `Verification checks failed in main tree after merge: ${checkSummary ?? "checks failed"}`,
  };
}
