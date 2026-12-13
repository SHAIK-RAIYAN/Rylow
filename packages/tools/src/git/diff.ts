import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { resolveInJail } from "@rylow/sandbox";
import { z } from "zod";
import { execGit } from "./git-runner.js";

export const gitDiffInputSchema = z.object({
  base: z
    .union([z.enum(["HEAD", "staged", "session", "checkpoint"]), z.string()])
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

  const diffArgs: string[] = ["diff"];
  const numstatArgs: string[] = ["diff", "--numstat"];

  if (base === "staged") {
    diffArgs.push("--cached");
    numstatArgs.push("--cached");
  } else if (base === "HEAD" || base === "session" || base === "checkpoint") {
    diffArgs.push("HEAD");
    numstatArgs.push("HEAD");
  } else {
    diffArgs.push(base);
    numstatArgs.push(base);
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

  let fullDiff = diffRes.stdout;
  let truncated = false;

  const rawBytes = Buffer.byteLength(fullDiff, "utf8");
  if (rawBytes > maxBytes) {
    // Truncate cleanly at a line boundary
    const buf = Buffer.from(fullDiff, "utf8");
    const slice = buf.subarray(0, maxBytes).toString("utf8");
    const lastNewline = slice.lastIndexOf("\n");
    const cleanSlice = lastNewline !== -1 ? slice.slice(0, lastNewline) : slice;
    fullDiff = `${cleanSlice}\n\n... [diff truncated: exceeded maxBytes limit of ${maxBytes} bytes]`;
    truncated = true;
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
