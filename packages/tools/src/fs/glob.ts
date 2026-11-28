import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { resolveInJail } from "@rylow/sandbox";
import picomatch from "picomatch";
import { z } from "zod";

export const globInputSchema = z.object({
  pattern: z
    .string()
    .describe("Glob pattern to match workspace file paths against (e.g. 'src/**/*.ts')."),
  path: z
    .string()
    .default(".")
    .describe("Workspace-relative root directory to search under (default '.')."),
  maxResults: z
    .number()
    .int()
    .max(5000)
    .default(500)
    .describe("Maximum number of matched paths to return (default 500, max 5000)."),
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
    "Finds files matching a glob pattern (e.g. '**/*.ts') under a specified root path, sorted by modification time.",
  inputSchema: globInputSchema,
  outputSchema: globOutputSchema,
  risk: "R0",
  concurrencySafe: true,
});

interface FileEntry {
  relPath: string;
  mtimeMs: number;
}

export async function executeGlob(
  input: GlobInput,
  workspaceRoot: string,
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

  const isMatch = picomatch(input.pattern, { dot: true });
  const maxResults = input.maxResults ?? 500;
  const matches: FileEntry[] = [];
  let truncated = false;

  async function walk(currentDir: string): Promise<void> {
    if (matches.length >= maxResults) {
      truncated = true;
      return;
    }

    let entries: string[];
    try {
      entries = await fs.readdir(currentDir);
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry === "node_modules" || entry === ".git") continue;

      const fullPath = path.join(currentDir, entry);
      let stat: import("node:fs").Stats;
      try {
        stat = await fs.stat(fullPath);
      } catch {
        continue;
      }

      if (stat.isDirectory()) {
        await walk(fullPath);
      } else {
        const relToSearchRoot = path.relative(check.resolvedPath, fullPath).replace(/\\/g, "/");

        if (isMatch(relToSearchRoot) || isMatch(entry)) {
          matches.push({
            relPath: relToSearchRoot,
            mtimeMs: stat.mtimeMs,
          });

          if (matches.length >= maxResults) {
            truncated = true;
            return;
          }
        }
      }
    }
  }

  await walk(check.resolvedPath);

  // Sort by modification time desc
  matches.sort((a, b) => b.mtimeMs - a.mtimeMs);

  return {
    ok: true,
    data: {
      matches: matches.map((m) => m.relPath),
      truncated,
    },
  };
}
