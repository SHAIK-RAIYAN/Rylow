import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot } from "@rylow/sandbox";
import { z } from "zod";
import { execGit } from "./git-runner.js";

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
  force: z.boolean().default(true).describe("Force removal even with local changes (remove)."),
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
    riskOf: (input) => (input.action === "list" || input.action === "diff" ? "R0" : "R1"),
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
      const agentId = input.agentId ?? `agt_${Math.random().toString(36).slice(2, 10)}`;
      const targetPath = input.path
        ? path.resolve(root, input.path)
        : path.resolve(baseWorktreeDir, agentId);

      await fs.mkdir(path.dirname(targetPath), { recursive: true });

      // Clean existing worktree if present
      if (input.force) {
        await execGit(["worktree", "remove", "--force", targetPath], root).catch(() => {});
        await fs.rm(targetPath, { recursive: true, force: true }).catch(() => {});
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

      let addRes = await execGit(
        ["worktree", "add", "-b", branchName, targetPath, resolvedSha],
        root,
      );
      if (addRes.exitCode !== 0) {
        await execGit(["branch", "-D", branchName], root).catch(() => {});
        addRes = await execGit(
          ["worktree", "add", "-b", branchName, targetPath, resolvedSha],
          root,
        );
        if (addRes.exitCode !== 0) {
          addRes = await execGit(["worktree", "add", "--detach", targetPath, resolvedSha], root);
        }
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
        path.join(targetPath, ".rylow-agent"),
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
      let targetPath = input.path ? path.resolve(root, input.path) : undefined;
      if (!targetPath && input.agentId) {
        targetPath = path.resolve(baseWorktreeDir, input.agentId);
      }
      if (!targetPath) {
        return {
          ok: false,
          error: "Either path or agentId is required to remove a worktree.",
        };
      }

      await execGit(["worktree", "remove", "--force", targetPath], root).catch(() => {});
      if (input.agentId) {
        await execGit(["branch", "-D", `rylow/${input.agentId}`], root).catch(() => {});
      }
      await fs.rm(targetPath, { recursive: true, force: true }).catch(() => {});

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
      let targetPath = input.path ? path.resolve(root, input.path) : undefined;
      if (!targetPath && input.agentId) {
        targetPath = path.resolve(baseWorktreeDir, input.agentId);
      }
      if (!targetPath) {
        return {
          ok: false,
          error: "Either path or agentId is required to diff a worktree.",
        };
      }

      let baseSha = input.baseSha;
      if (!baseSha) {
        try {
          const raw = await fs.readFile(path.join(targetPath, ".rylow-agent"), "utf8");
          const m: GitWorktreeMarker = JSON.parse(raw);
          baseSha = m.baseSha;
        } catch {
          baseSha = "HEAD";
        }
      }

      const [diffRes, numstatRes] = await Promise.all([
        execGit(["diff", baseSha, "--binary"], targetPath),
        execGit(["diff", baseSha, "--numstat"], targetPath),
      ]);

      const files: Array<{ path: string; added: number; removed: number }> = [];
      for (const line of numstatRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [addedStr, removedStr, filePath] = line.split(/\s+/);
        if (filePath) {
          files.push({
            path: filePath,
            added: Number.parseInt(addedStr || "0", 10) || 0,
            removed: Number.parseInt(removedStr || "0", 10) || 0,
          });
        }
      }

      return {
        ok: true,
        data: {
          isGitRepo: true,
          path: targetPath,
          baseSha,
          diff: diffRes.stdout,
          files,
        },
      };
    }
  }
}
