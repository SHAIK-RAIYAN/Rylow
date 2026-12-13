import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { resolveInJail } from "@rylow/sandbox";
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
  engine: z.enum(["regex"]).describe("Symbol extraction engine (regex-based)"),
  stale: z.boolean().describe("Whether the index was stale or freshly updated"),
});
export type RepoMapOutput = z.infer<typeof repoMapOutputSchema>;

export const repoMapContract: ToolContract<RepoMapInput, RepoMapOutput> = defineToolContract({
  name: "repo_map",
  description:
    "Returns a ranked repository symbol map for a path and optional query, showing top files and their symbol signatures within token budget. Symbols come from regex-based symbol extraction (not a full parser).",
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

  // The map is built by the core repo-map service (symbols, ranking, ignore rules,
  // secret exclusion). There is deliberately no second implementation here.
  return {
    ok: false,
    error: "REPO_MAP_UNAVAILABLE: no repo-map service is attached to this tool.",
    code: "REPO_MAP_UNAVAILABLE",
  };
}
