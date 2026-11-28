import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { resolveInJail } from "@rylow/sandbox";
import { z } from "zod";
import { execGit } from "./git-runner.js";

export const gitLogInputSchema = z.object({
  maxCount: z
    .number()
    .int()
    .min(1)
    .max(200)
    .default(20)
    .describe("Maximum number of commits to return (1 to 200, default 20)."),
  path: z
    .string()
    .optional()
    .describe("Optional workspace-relative file or directory path to filter commit history."),
  ref: z
    .string()
    .optional()
    .describe("Optional git ref or branch name to start log traversal from."),
});
export type GitLogInput = z.infer<typeof gitLogInputSchema>;

export const gitCommitInfoSchema = z.object({
  sha: z.string(),
  author: z.string(),
  date: z.string(),
  subject: z.string(),
});
export type GitCommitInfo = z.infer<typeof gitCommitInfoSchema>;

export const gitLogOutputSchema = z.object({
  commits: z.array(gitCommitInfoSchema),
});
export type GitLogOutput = z.infer<typeof gitLogOutputSchema>;

export const gitLogContract: ToolContract<GitLogInput, GitLogOutput> = defineToolContract({
  name: "git_log",
  description:
    "Fetches git commit history for the repository or a specific file path. Returns commit sha, author, date, and subject.",
  inputSchema: gitLogInputSchema,
  outputSchema: gitLogOutputSchema,
  risk: "R0",
  concurrencySafe: true,
});

export async function executeGitLog(
  input: GitLogInput,
  workspaceRoot: string,
): Promise<ToolExecutionResult<GitLogOutput>> {
  const maxCount = input.maxCount ?? 20;

  let safePath: string | undefined;
  if (input.path) {
    const check = resolveInJail(input.path, { workspaceRoot });
    if (!check.valid || !check.inJail) {
      return {
        ok: false,
        error: `Path traversal rejected: '${input.path}' resolves outside workspace jail.`,
      };
    }
    safePath = input.path;
  }

  // Format: %H (full sha) \x1f %an <%ae> (author) \x1f %aI (ISO date) \x1f %s (subject) \x1e (record sep)
  const args = ["log", `-n${maxCount}`, "--format=%H%x1f%an <%ae>%x1f%aI%x1f%s%x1e"];

  if (input.ref) {
    args.push(input.ref);
  }

  if (safePath) {
    args.push("--", safePath);
  }

  const res = await execGit(args, workspaceRoot);

  if (res.exitCode !== 0) {
    if (
      res.stderr.toLowerCase().includes("not a git repository") ||
      res.stderr.toLowerCase().includes("does not have any commits")
    ) {
      return {
        ok: true,
        data: { commits: [] },
      };
    }
    return {
      ok: false,
      error: `git log failed: ${res.stderr.trim() || res.stdout.trim()}`,
    };
  }

  const commits: GitCommitInfo[] = [];
  const records = res.stdout.split("\x1e");

  for (const record of records) {
    const trimmed = record.trim();
    if (!trimmed) continue;

    const fields = trimmed.split("\x1f");
    if (fields.length >= 4) {
      commits.push({
        sha: fields[0]?.trim() ?? "",
        author: fields[1]?.trim() ?? "",
        date: fields[2]?.trim() ?? "",
        subject: fields[3]?.trim() ?? "",
      });
    }
  }

  return {
    ok: true,
    data: { commits },
  };
}
