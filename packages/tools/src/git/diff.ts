import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { redactSecrets, resolveInJail } from "@rylow/sandbox";
import { z } from "zod";
import { execGit, unsafeRevision } from "./git-runner.js";

export const gitDiffInputSchema = z.object({
  base: z
    .union([z.enum(["HEAD", "staged"]), z.string()])
    .default("HEAD")
    .describe("What to diff against: 'HEAD' (default), 'staged' for the index, or any commit/ref."),
  paths: z
    .array(z.string())
    .optional()
    .describe("Limit the diff to these workspace-relative paths."),
  stat: z
    .boolean()
    .default(false)
    .describe("Return only per-file change counts instead of the full diff."),
  maxBytes: z
    .number()
    .int()
    .default(60000)
    .describe("Truncate the diff after this many bytes (default 60000)."),
});
export type GitDiffInput = z.infer<typeof gitDiffInputSchema>;

export const diffFileSummarySchema = z.object({
  path: z.string(),
  added: z.number(),
  removed: z.number(),
});
export type DiffFileSummary = z.infer<typeof diffFileSummarySchema>;

export const gitDiffOutputSchema = z.object({
  diff: z.string(),
  files: z.array(diffFileSummarySchema),
  truncated: z.boolean(),
  artifactId: z.string().optional(),
});
export type GitDiffOutput = z.infer<typeof gitDiffOutputSchema>;

export const gitDiffContract: ToolContract<GitDiffInput, GitDiffOutput> = defineToolContract({
  name: "git_diff",
  description:
    "Produces unified git diff against HEAD, staged index, or a specific commit/ref. Includes file changes and line counts.",
  inputSchema: gitDiffInputSchema,
  outputSchema: gitDiffOutputSchema,
  risk: "R0",
  concurrencySafe: true,
  render: (data) => {
    const added = data.files.reduce((n, f) => n + f.added, 0);
    const removed = data.files.reduce((n, f) => n + f.removed, 0);
    const header = `${data.files.length} file(s) changed, +${added} -${removed}${data.truncated ? " | diff truncated" : ""}`;
    const stat = data.files.map((f) => `${f.path} +${f.added} -${f.removed}`).join("\n");
    return {
      modelText: data.diff ? `${header}\n${data.diff}` : `${header}\n${stat || "(no changes)"}`,
      summary: header,
    };
  },
});

export async function executeGitDiff(
  input: GitDiffInput,
  workspaceRoot: string,
): Promise<ToolExecutionResult<GitDiffOutput>> {
  const base = input.base || "HEAD";
  const maxBytes = input.maxBytes ?? 60000;

  // Validate all paths within workspace jail
  const safePaths: string[] = [];
  if (input.paths && input.paths.length > 0) {
    for (const p of input.paths) {
      const check = resolveInJail(p, { workspaceRoot });
      if (!check.valid || !check.inJail) {
        return {
          ok: false,
          error: `Path traversal rejected: '${p}' resolves outside workspace jail.`,
        };
      }
      safePaths.push(p);
    }
  }

  // The old 'session' and 'checkpoint' bases silently diffed against HEAD. Say so.
  if (base === "session" || base === "checkpoint") {
    return {
      ok: false,
      error: `base '${base}' is not supported. Use 'HEAD', 'staged' or a commit/ref.`,
    };
  }
  if (base !== "staged" && base !== "HEAD") {
    // A leading dash would be parsed by git as an option (--output=<file> writes files).
    const unsafe = unsafeRevision(base, "base");
    if (unsafe) return { ok: false, error: unsafe };
  }

  // --relative: paths are relative to the workspace, not the repo top level.
  const diffArgs: string[] = ["diff", "--relative"];
  const numstatArgs: string[] = ["diff", "--relative", "--numstat"];

  if (base === "staged") {
    diffArgs.push("--cached");
    numstatArgs.push("--cached");
  } else if (base === "HEAD") {
    diffArgs.push("HEAD");
    numstatArgs.push("HEAD");
  } else {
    diffArgs.push("--end-of-options", base);
    numstatArgs.push("--end-of-options", base);
  }

  if (safePaths.length > 0) {
    diffArgs.push("--", ...safePaths);
    numstatArgs.push("--", ...safePaths);
  }

  // File stats (--numstat) and the full unified diff.
  // Both are read-only, so run them in parallel (no optional index locks).
  const [statRes, diffRes] = await Promise.all([
    execGit(numstatArgs, workspaceRoot),
    execGit(diffArgs, workspaceRoot),
  ]);
  const files: DiffFileSummary[] = [];

  if (statRes.exitCode === 0) {
    const lines = statRes.stdout.split(/\r?\n/);
    for (const line of lines) {
      if (!line) continue;
      const parts = line.split("\t");
      if (parts.length >= 3) {
        const addedStr = parts[0]?.trim() ?? "0";
        const removedStr = parts[1]?.trim() ?? "0";
        const filePath = parts.slice(2).join("\t").trim();

        // Handle binary files where numstat prints '-' '-'
        const added = addedStr === "-" ? 0 : Number.parseInt(addedStr, 10) || 0;
        const removed = removedStr === "-" ? 0 : Number.parseInt(removedStr, 10) || 0;

        files.push({ path: filePath, added, removed });
      }
    }
  } else if (statRes.stderr.toLowerCase().includes("not a git repository")) {
    return {
      ok: true,
      data: {
        diff: "",
        files: [],
        truncated: false,
      },
    };
  }

  // Unified diff result.
  if (diffRes.exitCode !== 0) {
    if (diffRes.stderr.toLowerCase().includes("not a git repository")) {
      return {
        ok: true,
        data: {
          diff: "",
          files: [],
          truncated: false,
        },
      };
    }
    return {
      ok: false,
      error: `git diff failed: ${diffRes.stderr.trim() || diffRes.stdout.trim()}`,
    };
  }

  let fullDiff = redactSecrets(diffRes.stdout);
  let truncated = diffRes.truncated === true;

  const rawBytes = Buffer.byteLength(fullDiff, "utf8");
  if (rawBytes > maxBytes) {
    // Truncate cleanly at a line boundary
    const buf = Buffer.from(fullDiff, "utf8");
    const slice = buf.subarray(0, maxBytes).toString("utf8");
    const lastNewline = slice.lastIndexOf("\n");
    const cleanSlice = lastNewline !== -1 ? slice.slice(0, lastNewline) : slice;
    fullDiff = `${cleanSlice}\n\n... [diff truncated: exceeded maxBytes limit of ${maxBytes} bytes]`;
    truncated = true;
  } else if (truncated) {
    fullDiff = `${fullDiff}\n\n... [diff truncated: git output too large]`;
  }

  return {
    ok: true,
    data: {
      diff: fullDiff,
      files,
      truncated,
    },
  };
}
