import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { isSecretPath, redactSecrets, resolveInJail } from "@rylow/sandbox";
import { z } from "zod";
import { execGit } from "./git-runner.js";

export const gitCommitInputSchema = z.object({
  message: z
    .string()
    .min(1)
    .max(5000)
    .describe("Commit message: a short subject line, optionally a blank line and details."),
  paths: z
    .array(z.string())
    .max(200)
    .optional()
    .describe("Workspace-relative paths to stage first. Omit to commit what is already staged."),
  all: z
    .boolean()
    .default(false)
    .describe("Stage every change to files git already tracks (git add -u) first."),
});
export type GitCommitInput = z.infer<typeof gitCommitInputSchema>;

export const gitCommitOutputSchema = z.object({
  sha: z.string(),
  subject: z.string(),
  files: z.array(z.string()),
});
export type GitCommitOutput = z.infer<typeof gitCommitOutputSchema>;

export const gitCommitContract: ToolContract<GitCommitInput, GitCommitOutput> = defineToolContract({
  name: "git_commit",
  description:
    "Commits staged changes (optionally staging paths first). Runs outside the sandbox so .git can be written; git hooks are off, staged changes are scanned for secrets, and there is no amend or force option. Needs approval.",
  inputSchema: gitCommitInputSchema,
  outputSchema: gitCommitOutputSchema,
  risk: "R2",
  concurrencySafe: false,
  render: (data) => ({
    modelText: `committed ${data.sha.slice(0, 10)} ${data.subject}\n${data.files.length} file(s): ${data.files.slice(0, 30).join(", ")}${data.files.length > 30 ? ", ..." : ""}`,
    summary: `committed ${data.sha.slice(0, 10)} ${data.subject}`,
  }),
});

const SCAN_BYTES = 2 * 1024 * 1024;

export async function executeGitCommit(
  input: GitCommitInput,
  workspaceRoot: string,
): Promise<ToolExecutionResult<GitCommitOutput>> {
  const safePaths: string[] = [];
  for (const p of input.paths ?? []) {
    const check = resolveInJail(p, { workspaceRoot });
    if (!check.valid || !check.inJail) {
      return { ok: false, error: `Path rejected: '${p}' is outside the workspace.` };
    }
    if (check.isSecret || isSecretPath(check.resolvedPath)) {
      return { ok: false, error: `SECRET_PATH: '${p}' looks like a secret file; not staging it.` };
    }
    safePaths.push(p);
  }

  const timeoutMs = 60_000;
  if (input.all) {
    const res = await execGit(["add", "-u"], workspaceRoot, { timeoutMs });
    if (res.exitCode !== 0) return { ok: false, error: `git add failed: ${res.stderr.trim()}` };
  }
  if (safePaths.length > 0) {
    const res = await execGit(["add", "--", ...safePaths], workspaceRoot, { timeoutMs });
    if (res.exitCode !== 0) return { ok: false, error: `git add failed: ${res.stderr.trim()}` };
  }

  const staged = await execGit(["diff", "--cached", "--name-only", "-z"], workspaceRoot, {
    timeoutMs,
  });
  if (staged.exitCode !== 0) {
    return { ok: false, error: `git failed: ${staged.stderr.trim() || "not a git repository"}` };
  }
  const files = staged.stdout.split("\0").filter(Boolean);
  if (files.length === 0) {
    return {
      ok: false,
      error: "NOTHING_TO_COMMIT: no staged changes. Pass paths or all: true.",
      code: "NOTHING_TO_COMMIT",
    };
  }

  const secretFile = files.find((f) => isSecretPath(f));
  if (secretFile) {
    return {
      ok: false,
      error: `SECRET_IN_COMMIT: '${secretFile}' is a secret file and is staged. Unstage it (git restore --staged) first.`,
      code: "SECRET_IN_COMMIT",
    };
  }
  const diff = await execGit(["diff", "--cached", "--no-color", "--no-ext-diff"], workspaceRoot, {
    timeoutMs,
    maxBytes: SCAN_BYTES,
  });
  if (redactSecrets(diff.stdout) !== diff.stdout) {
    return {
      ok: false,
      error:
        "SECRET_IN_COMMIT: the staged changes contain something that looks like a secret (key, token or password). Remove it, then commit again.",
      code: "SECRET_IN_COMMIT",
    };
  }

  const commit = await execGit(
    ["-c", "core.editor=true", "commit", "--no-edit", "-m", input.message],
    workspaceRoot,
    { timeoutMs },
  );
  if (commit.exitCode !== 0) {
    return {
      ok: false,
      error: `git commit failed: ${commit.stderr.trim() || commit.stdout.trim()}`,
      code: "COMMIT_FAILED",
    };
  }
  const sha = (await execGit(["rev-parse", "HEAD"], workspaceRoot)).stdout.trim();
  return {
    ok: true,
    data: { sha, subject: input.message.split(/\r?\n/)[0] ?? "", files },
  };
}
