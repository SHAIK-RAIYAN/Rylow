import * as fs from "node:fs/promises";
import * as path from "node:path";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { canonicalWorkspaceRoot, isSecretPath, resolveInJail } from "@rylow/sandbox";
import { z } from "zod";

export const repoMapInputSchema = z.object({
  path: z.string().default(".").describe("Subdirectory or file path to scope the repo map to"),
  query: z
    .string()
    .optional()
    .describe("Optional query terms or symbol keywords to focus the map around"),
  maxTokens: z
    .number()
    .int()
    .min(100)
    .max(8000)
    .default(2000)
    .describe("Maximum token budget for the formatted repo map slice"),
});
export type RepoMapInput = z.infer<typeof repoMapInputSchema>;

export const repoMapOutputSchema = z.object({
  map: z.string().describe("Formatted tree of ranked files and symbol signatures"),
  files: z.number().int().describe("Total number of files analyzed and indexed"),
  engine: z.enum(["regex"]).describe("Parsing engine used (regex-based symbol extraction)"),
  stale: z.boolean().describe("Whether the index was stale or freshly updated"),
});
export type RepoMapOutput = z.infer<typeof repoMapOutputSchema>;

export const repoMapContract: ToolContract<RepoMapInput, RepoMapOutput> = defineToolContract({
  name: "repo_map",
  description:
    "Returns a ranked repository symbol map using regex-based symbol extraction for a path and optional query, showing top files and their symbol signatures within token budget.",
  inputSchema: repoMapInputSchema,
  outputSchema: repoMapOutputSchema,
  risk: "R0",
  concurrencySafe: true,
});

export interface RepoMapExecutionOptions {
  buildRepoMap?: (options: {
    targetPath: string;
    query?: string | undefined;
    maxTokens?: number | undefined;
  }) => Promise<RepoMapOutput> | RepoMapOutput;
}

/**
 * Executes repo_map tool within path jail boundaries.
 */
export async function executeRepoMap(
  input: RepoMapInput,
  workspaceRoot: string,
  options?: RepoMapExecutionOptions,
): Promise<ToolExecutionResult<RepoMapOutput>> {
  const check = resolveInJail(input.path || ".", { workspaceRoot });
  if (!check.valid || !check.inJail) {
    return {
      ok: false,
      error: check.error || `PATH_OUTSIDE_WORKSPACE: '${input.path}'`,
      code: "PATH_OUTSIDE_WORKSPACE",
    };
  }

  if (options?.buildRepoMap) {
    try {
      const res = await options.buildRepoMap({
        targetPath: check.resolvedPath,
        query: input.query,
        maxTokens: input.maxTokens ?? 2000,
      });
      return {
        ok: true,
        data: res,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        error: `Failed to build repo map: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  // Fallback standalone implementation when no service is injected
  try {
    const lines: string[] = [];
    let fileCount = 0;
    const maxTokens = input.maxTokens ?? 2000;
    let tokensEstimate = 0;

    async function walk(dir: string): Promise<void> {
      let entries: string[];
      try {
        entries = await fs.readdir(dir);
      } catch {
        return;
      }

      for (const entry of entries) {
        if (entry === "node_modules" || entry === ".git" || entry === "dist") continue;
        const full = path.join(dir, entry);
        if (isSecretPath(full)) continue;

        let stat: import("node:fs").Stats;
        try {
          stat = await fs.stat(full);
        } catch {
          continue;
        }

        if (stat.isDirectory()) {
          await walk(full);
        } else {
          fileCount++;
          const rel = path
            .relative(canonicalWorkspaceRoot(workspaceRoot), full)
            .replace(/\\/g, "/");
          const cost = Math.ceil(rel.length / 4);
          if (tokensEstimate + cost <= maxTokens) {
            lines.push(rel);
            tokensEstimate += cost;
          }
        }
      }
    }

    await walk(check.resolvedPath);

    return {
      ok: true,
      data: {
        map: lines.join("\n"),
        files: fileCount,
        engine: "regex",
        stale: false,
      },
    };
  } catch (err: unknown) {
    return {
      ok: false,
      error: `Failed to read path: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
