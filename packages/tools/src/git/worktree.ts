import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { z } from "zod";
import { execGit } from "./git-runner.js";

export const gitWorktreeScopeSchema = z.object({
  write: z
    .boolean()
    .default(true)
    .describe("Whether writes are enabled inside the worktree scope."),
  files: z
    .array(z.string())
    .default([])
    .describe("Allowed workspace-relative file paths for this subagent worktree."),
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
    .describe("Worktree operation: 'add', 'remove', 'list', 'prune', or 'diff'."),
  agentId: z.string().optional().describe("Subagent ID associated with the worktree."),
  path: z.string().optional().describe("Explicit filesystem path for the git worktree."),
  baseSha: z.string().optional().describe("Base commit SHA to check out when creating a worktree."),
  branch: z.string().optional().describe("Branch name to create or inspect for the worktree."),
  force: z
    .boolean()
    .default(true)
    .describe("Force creation/removal even with existing worktree state (default true)."),
  worktreeDir: z.string().optional().describe("Base directory for managed subagent worktrees."),
  scope: gitWorktreeScopeSchema
    .optional()
    .describe("Optional declared write/file scope stored in .rylow-agent marker."),
  sessionId: z
    .string()
    .optional()
    .describe("Optional session ID to record in the worktree marker."),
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
  const root = path.resolve(workspaceRoot);
  const revCheck = await execGit(["rev-parse", "--is-inside-work-tree"], root);
  if (revCheck.exitCode !== 0) {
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

      // Resolve base commit SHA
      const shaRes = await execGit(["rev-parse", input.baseSha ?? "HEAD"], root);
      if (shaRes.exitCode !== 0) {
        return {
          ok: false,
          error: `Failed to resolve base ref '${input.baseSha ?? "HEAD"}': ${shaRes.stderr}`,
        };
      }
      const resolvedSha = shaRes.stdout.trim();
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

      const diffRes = await execGit(["diff", baseSha, "--binary"], targetPath);
      const numstatRes = await execGit(["diff", baseSha, "--numstat"], targetPath);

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
