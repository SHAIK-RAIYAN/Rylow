import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot } from "@rylow/sandbox";
import { z } from "zod";
import { execGit, unsafeRevision } from "./git-runner.js";

const IS_CASE_INSENSITIVE = process.platform === "win32" || process.platform === "darwin";
const MARKER_FILE = ".rylow-agent";
/** Cap on the diff text returned by the diff action (bytes). */
const WORKTREE_DIFF_MAX_BYTES = 200_000;
const SAFE_AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function comparable(p: string): string {
  const resolved = path.resolve(p);
  return IS_CASE_INSENSITIVE ? resolved.toLowerCase() : resolved;
}

async function realpathLoose(p: string): Promise<string> {
  try {
    return await fs.realpath(p);
  } catch {
    return path.resolve(p);
  }
}

function isInside(child: string, parent: string): boolean {
  const c = comparable(child);
  const p = comparable(parent);
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}

/** Worktree paths git knows about, canonicalised (the main checkout comes first). */
async function registeredWorktrees(root: string): Promise<string[]> {
  const res = await execGit(["worktree", "list", "--porcelain"], root);
  if (res.exitCode !== 0) return [];
  const out: string[] = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) out.push(await realpathLoose(line.slice(9).trim()));
  }
  return out;
}

/**
 * Resolves the worktree an action targets. Only a worktree that git lists, that is not
 * the main checkout and that carries a .rylow-agent marker qualifies, so no action can
 * touch an arbitrary directory.
 */
async function resolveOwnedWorktree(
  root: string,
  baseWorktreeDir: string,
  input: { path?: string | undefined; agentId?: string | undefined },
): Promise<{ ok: true; target: string } | { ok: false; error: string }> {
  let candidate: string | undefined;
  if (input.path) candidate = path.resolve(root, input.path);
  else if (input.agentId) {
    if (!SAFE_AGENT_ID.test(input.agentId)) return { ok: false, error: "Invalid agentId." };
    candidate = path.resolve(baseWorktreeDir, input.agentId);
  }
  if (!candidate) return { ok: false, error: "Either path or agentId is required." };
  const real = await realpathLoose(candidate);
  const registered = await registeredWorktrees(root);
  const isMain = registered[0] !== undefined && comparable(registered[0]) === comparable(root);
  const list = isMain ? registered.slice(1) : registered;
  const match = list.find((w) => comparable(w) === comparable(real));
  if (!match) {
    return {
      ok: false,
      error: `'${input.path ?? input.agentId}' is not a worktree created by this tool.`,
    };
  }
  try {
    await fs.access(path.join(match, MARKER_FILE));
  } catch {
    return { ok: false, error: `'${input.path ?? input.agentId}' has no ${MARKER_FILE} marker.` };
  }
  return { ok: true, target: match };
}

export const gitWorktreeScopeSchema = z.object({
  write: z.boolean().default(true).describe("Whether the agent may write in the worktree."),
  files: z
    .array(z.string())
    .default([])
    .describe("Workspace-relative paths the agent is scoped to."),
});
export type GitWorktreeScope = z.infer<typeof gitWorktreeScopeSchema>;

export const gitWorktreeMarkerSchema = z.object({
  agentId: z.string(),
  sessionId: z.string().optional(),
  baseSha: z.string(),
  createdAt: z.string(),
  scope: gitWorktreeScopeSchema.default({ write: true, files: [] }),
});
export type GitWorktreeMarker = z.infer<typeof gitWorktreeMarkerSchema>;

export const gitWorktreeInputSchema = z.object({
  action: z
    .enum(["add", "remove", "list", "prune", "diff"])
    .describe(
      "Operation: add, remove, list or prune worktrees, or diff a worktree against its base.",
    ),
  agentId: z.string().optional().describe("Subagent id that owns the worktree (add/remove/diff)."),
  path: z.string().optional().describe("Worktree directory (remove/diff)."),
  baseSha: z.string().optional().describe("Commit to base a new worktree on (default: HEAD)."),
  branch: z.string().optional().describe("Branch name for a new worktree."),
  force: z
    .boolean()
    .default(false)
    .describe(
      "add: replace an existing Rylow worktree at the same path (never any other directory).",
    ),
  worktreeDir: z.string().optional().describe("Parent directory for new worktrees."),
  scope: gitWorktreeScopeSchema
    .optional()
    .describe("Write permission and file scope recorded for the agent."),
  sessionId: z.string().optional().describe("Session id recorded in the worktree marker."),
});
export type GitWorktreeInput = z.infer<typeof gitWorktreeInputSchema>;

export const gitWorktreeEntrySchema = z.object({
  path: z.string(),
  head: z.string().optional(),
  branch: z.string().optional(),
  agentId: z.string().optional(),
  sessionId: z.string().optional(),
  baseSha: z.string().optional(),
  createdAt: z.string().optional(),
  scope: gitWorktreeScopeSchema.optional(),
});
export type GitWorktreeEntry = z.infer<typeof gitWorktreeEntrySchema>;

export const gitWorktreeOutputSchema = z.object({
  isGitRepo: z.boolean().default(true),
  worktrees: z.array(gitWorktreeEntrySchema).optional(),
  path: z.string().optional(),
  branch: z.string().optional(),
  baseSha: z.string().optional(),
  diff: z.string().optional(),
  files: z
    .array(
      z.object({
        path: z.string(),
        added: z.number(),
        removed: z.number(),
      }),
    )
    .optional(),
  removed: z.boolean().optional(),
  pruned: z.number().optional(),
});
export type GitWorktreeOutput = z.infer<typeof gitWorktreeOutputSchema>;

export const gitWorktreeContract: ToolContract<GitWorktreeInput, GitWorktreeOutput> =
  defineToolContract({
    name: "git_worktree",
    description:
      "Manages isolated git worktrees for subagents (add, remove, list, prune, diff) with .rylow-agent marker files.",
    inputSchema: gitWorktreeInputSchema,
    outputSchema: gitWorktreeOutputSchema,
    risk: "R1",
    concurrencySafe: false,
    // remove deletes a directory tree, so it always asks like delete_path.
    riskOf: (input) =>
      input.action === "list" || input.action === "diff"
        ? "R0"
        : input.action === "remove"
          ? "R3"
          : "R1",
  });

export async function executeGitWorktree(
  input: GitWorktreeInput,
  workspaceRoot: string,
): Promise<ToolExecutionResult<GitWorktreeOutput>> {
  // Canonical root so paths we build agree with the realpath'd paths git reports.
  const root = canonicalWorkspaceRoot(workspaceRoot);
  // One rev-parse answers "is this a repo?" and, for add, also resolves the base ref.
  const baseRef = input.action === "add" ? (input.baseSha ?? "HEAD") : undefined;
  const revCheck = await execGit(
    ["rev-parse", "--is-inside-work-tree", ...(baseRef ? [baseRef] : [])],
    root,
  );
  const [insideWorkTree, resolvedBaseSha] = revCheck.stdout.trim().split(/\r?\n/);
  if (insideWorkTree?.trim() !== "true") {
    return {
      ok: false,
      error: "Workspace is not a git repository.",
      data: { isGitRepo: false },
    };
  }

  const repoName = path.basename(root);
  const baseWorktreeDir = input.worktreeDir
    ? path.resolve(input.worktreeDir)
    : path.resolve(root, "..", ".rylow-worktrees", repoName);

  switch (input.action) {
    case "add": {
      if (input.agentId !== undefined && !SAFE_AGENT_ID.test(input.agentId)) {
        return { ok: false, error: "Invalid agentId: use letters, digits, '.', '_' or '-'." };
      }
      const agentId = input.agentId ?? `agt_${Math.random().toString(36).slice(2, 10)}`;
      const targetPath = input.path
        ? path.resolve(root, input.path)
        : path.resolve(baseWorktreeDir, agentId);

      // A worktree can never live in, or above, the workspace it was cut from.
      if (isInside(targetPath, root) || isInside(root, targetPath)) {
        return {
          ok: false,
          error: "Worktree path must be outside the workspace.",
        };
      }

      // Base commit SHA, resolved by the rev-parse above
      if (revCheck.exitCode !== 0 || !resolvedBaseSha) {
        return {
          ok: false,
          error: `Failed to resolve base ref '${baseRef}': ${revCheck.stderr}`,
        };
      }
      const resolvedSha = resolvedBaseSha.trim();
      const branchName = input.branch ?? `rylow/${agentId}`;
      const badBranch = unsafeRevision(branchName, "branch");
      if (badBranch) return { ok: false, error: badBranch };
      const refCheck = await execGit(["check-ref-format", "--branch", branchName], root);
      if (refCheck.exitCode !== 0) {
        return { ok: false, error: `Invalid branch name '${branchName}'.` };
      }

      await execGit(["worktree", "prune"], root);

      // Never delete a directory we do not own. A Rylow worktree is replaced only with
      // force; anything else that already exists and is not empty is an error.
      const existing = await resolveOwnedWorktree(root, baseWorktreeDir, { path: targetPath });
      if (existing.ok) {
        if (!input.force) {
          return {
            ok: false,
            error: `A worktree already exists at '${targetPath}'. Pass force to replace it.`,
          };
        }
        await execGit(["worktree", "remove", "--force", existing.target], root);
      } else {
        const entries = await fs.readdir(targetPath).catch(() => undefined);
        if (entries && entries.length > 0) {
          return {
            ok: false,
            error: `'${targetPath}' already exists and is not a Rylow worktree.`,
          };
        }
      }

      await fs.mkdir(path.dirname(targetPath), { recursive: true });

      // An existing branch is only replaced inside the rylow/ namespace (our own
      // leftovers). A user branch is never deleted.
      const branchExists =
        (await execGit(["rev-parse", "--verify", "--quiet", `refs/heads/${branchName}`], root))
          .exitCode === 0;
      if (branchExists) {
        if (!branchName.startsWith("rylow/")) {
          return {
            ok: false,
            error: `BRANCH_EXISTS: branch '${branchName}' already exists. Pick another name.`,
          };
        }
        const del = await execGit(["branch", "-D", branchName], root);
        if (del.exitCode !== 0) {
          return {
            ok: false,
            error: `BRANCH_EXISTS: branch '${branchName}' is in use: ${del.stderr.trim()}`,
          };
        }
      }

      let addRes = await execGit(
        ["worktree", "add", "-b", branchName, targetPath, resolvedSha],
        root,
      );
      if (addRes.exitCode !== 0) {
        addRes = await execGit(["worktree", "add", "--detach", targetPath, resolvedSha], root);
      }

      if (addRes.exitCode !== 0) {
        return {
          ok: false,
          error: `Failed to create git worktree: ${addRes.stderr || addRes.stdout}`,
        };
      }

      // Write marker file
      const marker: GitWorktreeMarker = {
        agentId,
        sessionId: input.sessionId,
        baseSha: resolvedSha,
        createdAt: new Date().toISOString(),
        scope: input.scope ?? { write: true, files: [] },
      };

      await fs.writeFile(
        path.join(targetPath, MARKER_FILE),
        JSON.stringify(marker, null, 2),
        "utf8",
      );

      return {
        ok: true,
        data: {
          isGitRepo: true,
          path: targetPath,
          branch: branchName,
          baseSha: resolvedSha,
        },
      };
    }

    case "list": {
      const listRes = await execGit(["worktree", "list", "--porcelain"], root);
      if (listRes.exitCode !== 0) {
        return {
          ok: false,
          error: `Failed to list worktrees: ${listRes.stderr}`,
        };
      }

      const blocks = listRes.stdout.trim().split(/\r?\n\r?\n/);
      const worktrees: GitWorktreeEntry[] = [];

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

        let marker: Partial<GitWorktreeMarker> = {};
        try {
          const raw = await fs.readFile(path.join(wtPath, ".rylow-agent"), "utf8");
          marker = JSON.parse(raw);
        } catch {
          // not a rylow worktree
        }

        worktrees.push({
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

      return {
        ok: true,
        data: {
          isGitRepo: true,
          worktrees,
        },
      };
    }

    case "remove": {
      const owned = await resolveOwnedWorktree(root, baseWorktreeDir, input);
      if (!owned.ok) return { ok: false, error: owned.error };
      const targetPath = owned.target;

      // The .rylow-agent marker is untracked, so a plain remove would always refuse.
      // The target is a verified Rylow worktree and the call is R3 (user approved).
      const rm = await execGit(["worktree", "remove", "--force", targetPath], root);
      if (rm.exitCode !== 0) {
        return {
          ok: false,
          error: `Failed to remove worktree: ${rm.stderr.trim() || rm.stdout.trim()}`,
        };
      }
      // Drop the branch only when it is the rylow/ branch this tool created for the agent.
      if (input.agentId && SAFE_AGENT_ID.test(input.agentId)) {
        await execGit(["branch", "-D", `rylow/${input.agentId}`], root).catch(() => {});
      }

      return {
        ok: true,
        data: {
          isGitRepo: true,
          removed: true,
          path: targetPath,
        },
      };
    }

    case "prune": {
      await execGit(["worktree", "prune"], root);

      let prunedCount = 0;
      try {
        const listRes = await execGit(["worktree", "list", "--porcelain"], root);
        const activePaths = new Set(
          listRes.stdout
            .split(/\r?\n/)
            .filter((l) => l.startsWith("worktree "))
            .map((l) => path.resolve(l.slice(9).trim())),
        );

        const entries = await fs.readdir(baseWorktreeDir, { withFileTypes: true });
        for (const ent of entries) {
          if (!ent.isDirectory()) continue;
          const subPath = path.resolve(baseWorktreeDir, ent.name);
          if (!activePaths.has(subPath)) {
            try {
              await fs.access(path.join(subPath, ".rylow-agent"));
              await fs.rm(subPath, { recursive: true, force: true });
              prunedCount++;
            } catch {
              // Not our marker
            }
          }
        }
      } catch {
        // base dir might not exist
      }

      return {
        ok: true,
        data: {
          isGitRepo: true,
          pruned: prunedCount,
        },
      };
    }

    case "diff": {
      const owned = await resolveOwnedWorktree(root, baseWorktreeDir, input);
      if (!owned.ok) return { ok: false, error: owned.error };
      const targetPath = owned.target;

      let baseSha = input.baseSha;
      if (!baseSha) {
        try {
          const raw = await fs.readFile(path.join(targetPath, MARKER_FILE), "utf8");
          const m: GitWorktreeMarker = JSON.parse(raw);
          baseSha = m.baseSha;
        } catch {
          baseSha = "HEAD";
        }
      }
      const badBase = unsafeRevision(baseSha, "baseSha");
      if (badBase) return { ok: false, error: badBase };

      // Files the subagent created are untracked and git diff skips them. Intent-to-add
      // puts them in the index (no content) so they show up as new files.
      await execGit(["add", "-N", "--", "."], targetPath).catch(() => {});
      const [diffRes, numstatRes] = await Promise.all([
        execGit(["diff", "--end-of-options", baseSha], targetPath, {
          maxBytes: WORKTREE_DIFF_MAX_BYTES * 4,
        }),
        execGit(["diff", "--numstat", "--end-of-options", baseSha], targetPath),
      ]);

      const files: Array<{ path: string; added: number; removed: number }> = [];
      for (const line of numstatRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [addedStr, removedStr, ...rest] = line.split("	");
        const filePath = rest.join("	");
        if (filePath) {
          files.push({
            path: filePath,
            added: Number.parseInt(addedStr || "0", 10) || 0,
            removed: Number.parseInt(removedStr || "0", 10) || 0,
          });
        }
      }

      let diffText = diffRes.stdout;
      if (Buffer.byteLength(diffText, "utf8") > WORKTREE_DIFF_MAX_BYTES || diffRes.truncated) {
        diffText = `${Buffer.from(diffText, "utf8").subarray(0, WORKTREE_DIFF_MAX_BYTES).toString("utf8")}

... [diff truncated: ${files.length} files changed, use files for the list]`;
      }

      return {
        ok: true,
        data: {
          isGitRepo: true,
          path: targetPath,
          baseSha,
          diff: diffText,
          files,
        },
      };
    }
  }
}
