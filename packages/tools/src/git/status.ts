import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { z } from "zod";
import { execGit } from "./git-runner.js";

export const fileStatusSchema = z.object({
  path: z.string(),
  status: z.enum(["added", "modified", "deleted", "renamed", "copied"]),
  origPath: z.string().optional(),
});
export type FileStatus = z.infer<typeof fileStatusSchema>;

export const gitStatusInputSchema = z.object({});
export type GitStatusInput = z.infer<typeof gitStatusInputSchema>;

export const gitStatusOutputSchema = z.object({
  isGitRepo: z.boolean(),
  branch: z.string().nullable(),
  upstream: z.string().nullable(),
  ahead: z.number(),
  behind: z.number(),
  staged: z.array(fileStatusSchema),
  unstaged: z.array(fileStatusSchema),
  untracked: z.array(z.string()),
  conflicted: z.array(z.string()),
});
export type GitStatusOutput = z.infer<typeof gitStatusOutputSchema>;

export const gitStatusContract: ToolContract<GitStatusInput, GitStatusOutput> = defineToolContract({
  name: "git_status",
  description:
    "Inspects working directory and index status (branch, ahead/behind, staged, unstaged, untracked, conflicted files).",
  inputSchema: gitStatusInputSchema,
  outputSchema: gitStatusOutputSchema,
  risk: "R0",
  concurrencySafe: true,
});

function mapStatusCode(
  code: string,
): "added" | "modified" | "deleted" | "renamed" | "copied" | null {
  switch (code) {
    case "A":
      return "added";
    case "M":
      return "modified";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    default:
      return null;
  }
}

export async function executeGitStatus(
  _input: GitStatusInput,
  workspaceRoot: string,
): Promise<ToolExecutionResult<GitStatusOutput>> {
  const res = await execGit(["status", "--porcelain=v2", "--branch"], workspaceRoot);
  if (res.exitCode !== 0) {
    if (res.stderr.toLowerCase().includes("not a git repository")) {
      return {
        ok: true,
        data: {
          isGitRepo: false,
          branch: null,
          upstream: null,
          ahead: 0,
          behind: 0,
          staged: [],
          unstaged: [],
          untracked: [],
          conflicted: [],
        },
      };
    }
    return {
      ok: false,
      error: `git status failed: ${res.stderr.trim() || res.stdout.trim()}`,
    };
  }

  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const staged: FileStatus[] = [];
  const unstaged: FileStatus[] = [];
  const untracked: string[] = [];
  const conflicted: string[] = [];

  const lines = res.stdout.split(/\r?\n/);
  for (const line of lines) {
    if (!line) continue;

    if (line.startsWith("# branch.head ")) {
      const headVal = line.slice("# branch.head ".length).trim();
      branch = headVal === "(detached)" ? null : headVal;
    } else if (line.startsWith("# branch.upstream ")) {
      upstream = line.slice("# branch.upstream ".length).trim();
    } else if (line.startsWith("# branch.ab ")) {
      const match = line.match(/\+(\d+)\s+-(\d+)/);
      if (match) {
        ahead = Number.parseInt(match[1] ?? "0", 10);
        behind = Number.parseInt(match[2] ?? "0", 10);
      }
    } else if (line.startsWith("1 ")) {
      // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
      const parts = line.split(" ");
      const xy = parts[1] ?? "..";
      const filePath = parts.slice(8).join(" ");
      const x = xy[0] ?? ".";
      const y = xy[1] ?? ".";

      const stagedStatus = mapStatusCode(x);
      if (stagedStatus) {
        staged.push({ path: filePath, status: stagedStatus });
      }

      const unstagedStatus = mapStatusCode(y);
      if (unstagedStatus) {
        unstaged.push({ path: filePath, status: unstagedStatus });
      }
    } else if (line.startsWith("2 ")) {
      // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <Xscore> <path>\t<origPath>
      const tabIdx = line.indexOf("\t");
      let origPath: string | undefined;
      let linePrefix = line;
      if (tabIdx !== -1) {
        origPath = line.slice(tabIdx + 1).trim();
        linePrefix = line.slice(0, tabIdx);
      }
      const parts = linePrefix.split(" ");
      const xy = parts[1] ?? "..";
      const filePath = parts.slice(9).join(" ");
      const x = xy[0] ?? ".";
      const y = xy[1] ?? ".";

      const stagedStatus = mapStatusCode(x);
      if (stagedStatus) {
        staged.push({ path: filePath, status: stagedStatus, origPath });
      }

      const unstagedStatus = mapStatusCode(y);
      if (unstagedStatus) {
        unstaged.push({ path: filePath, status: unstagedStatus });
      }
    } else if (line.startsWith("u ")) {
      // Unmerged / conflicted
      const parts = line.split(" ");
      const filePath = parts.slice(10).join(" ");
      conflicted.push(filePath || parts[parts.length - 1] || "");
    } else if (line.startsWith("? ")) {
      // Untracked
      const filePath = line.slice(2).trim();
      untracked.push(filePath);
    }
  }

  // Porcelain v2 paths are relative to the workspace (cwd); entries in the repo outside
  // it appear as '../x'. read_file cannot open those, so leave them out.
  const inside = (p: string): boolean => !p.startsWith("../");
  const insideFiles = (items: FileStatus[]): FileStatus[] => items.filter((i) => inside(i.path));

  return {
    ok: true,
    data: {
      isGitRepo: true,
      branch,
      upstream,
      ahead,
      behind,
      staged: insideFiles(staged),
      unstaged: insideFiles(unstaged),
      untracked: untracked.filter(inside),
      conflicted: conflicted.filter(inside),
    },
  };
}
