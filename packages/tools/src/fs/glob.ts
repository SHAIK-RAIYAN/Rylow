import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, resolveInJail, walkFiles } from "@rylow/sandbox";
import picomatch from "picomatch";
import { z } from "zod";

/** Hard cap on matches collected before sorting by mtime. */
const GLOB_COLLECT_CAP = 20_000;
const GLOB_WALK = { skipDirs: new Set(["node_modules", ".git"]), skipSecrets: false };

export const globInputSchema = z.object({
  pattern: z.string().describe("Glob pattern, e.g. '**/*.ts' or 'src/**/test_*.py'."),
  path: z
    .string()
    .default(".")
    .describe("Workspace-relative directory to search under (default: workspace root)."),
  maxResults: z
    .number()
    .int()
    .min(1)
    .max(5000)
    .default(500)
    .describe("Maximum number of paths to return (default 500)."),
});
export type GlobInput = z.infer<typeof globInputSchema>;

export const globOutputSchema = z.object({
  matches: z.array(z.string()),
  truncated: z.boolean(),
});
export type GlobOutput = z.infer<typeof globOutputSchema>;

export const globContract: ToolContract<GlobInput, GlobOutput> = defineToolContract({
  name: "glob",
  description:
    "Finds files matching a glob pattern (e.g. '**/*.ts') under a directory, newest first. Returns workspace-relative paths that can be passed to read_file. Respects .gitignore.",
  inputSchema: globInputSchema,
  outputSchema: globOutputSchema,
  risk: "R0",
  concurrencySafe: true,
  render: (data) => {
    const header = `${data.matches.length} file(s)${data.truncated ? " | truncated: use a more specific pattern" : ""}`;
    return {
      modelText:
        data.matches.length === 0
          ? `${header} (no matches)`
          : `${header}\n${data.matches.join("\n")}`,
      summary: header,
    };
  },
});

interface FileEntry {
  relPath: string;
  mtimeMs: number;
}

export async function executeGlob(
  input: GlobInput,
  workspaceRoot: string,
  options?: { signal?: AbortSignal | undefined },
): Promise<ToolExecutionResult<GlobOutput>> {
  const check = resolveInJail(input.path || ".", { workspaceRoot });
  if (!check.valid || !check.inJail) {
    return {
      ok: false,
      error: check.error || `PATH_OUTSIDE_WORKSPACE: '${input.path}'`,
      code: "PATH_OUTSIDE_WORKSPACE",
    };
  }

  if (!existsSync(check.resolvedPath)) {
    return {
      ok: false,
      error: `NOT_FOUND: Path not found at '${input.path}'`,
      code: "NOT_FOUND",
    };
  }

  // Case-insensitive where the file system is (like the path jail and the .gitignore matcher).
  const caseInsensitive = process.platform === "win32" || process.platform === "darwin";
  const isMatch = picomatch(input.pattern, { dot: true, nocase: caseInsensitive });
  const maxResults = input.maxResults ?? 500;
  if ((await fs.stat(check.resolvedPath)).isFile()) {
    return {
      ok: false,
      error: `NOT_A_DIRECTORY: '${input.path}' is a file. Pass a directory as path.`,
      code: "NOT_A_DIRECTORY",
    };
  }
  const root = canonicalWorkspaceRoot(workspaceRoot);
  const matches: FileEntry[] = [];
  let hitCap = false;

  // Collect every match (up to a hard cap) so the mtime sort covers all of them, not just
  // the first N found.
  await walkFiles(check.resolvedPath, root, GLOB_WALK, async (fullPath, entry) => {
    if (options?.signal?.aborted) return false;
    const relPath = path.relative(root, fullPath).replace(/\\/g, "/");
    const relToSearchRoot = path.relative(check.resolvedPath, fullPath).replace(/\\/g, "/");
    if (!isMatch(relToSearchRoot) && !isMatch(entry.name) && !isMatch(relPath)) return true;
    if (matches.length >= GLOB_COLLECT_CAP) {
      hitCap = true;
      return false;
    }
    const stat = await fs.stat(fullPath).catch(() => undefined);
    if (stat) matches.push({ relPath, mtimeMs: stat.mtimeMs });
    return true;
  });

  // Newest first; ties by path for stable output.
  matches.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.relPath < b.relPath ? -1 : 1));

  return {
    ok: true,
    data: {
      // Workspace-relative, so results can be passed straight to read_file.
      matches: matches.slice(0, maxResults).map((m) => m.relPath),
      truncated: hitCap || matches.length > maxResults,
    },
  };
}
