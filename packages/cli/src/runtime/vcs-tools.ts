import * as fs from "node:fs";
import * as path from "node:path";
import type { ToolRegistry } from "@rylow/core";
import {
  createGitHubTools,
  createVercelTools,
  type GitHubBackend,
  type GitHubOptions,
  resolveGitHubBackend,
  resolveVercelBackend,
  type VercelBackend,
  type VercelOptions,
} from "@rylow/integrations";
import { wrapIntegrationTool } from "./integration-tool.js";

/**
 * True when `command` exists as a file in one of the PATH directories.
 * Pure filesystem scan: no process is spawned.
 */
export function isOnPath(command: string, env: NodeJS.ProcessEnv): boolean {
  const pathVar = env.PATH ?? env.Path ?? env.path ?? "";
  const dirs = pathVar.split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === "win32"
      ? ["", ...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)]
      : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      try {
        if (fs.statSync(path.join(dir, `${command}${ext}`)).isFile()) return true;
      } catch {
        // not here
      }
    }
  }
  return false;
}

export interface VcsToolsOptions {
  registry: ToolRegistry;
  env: NodeJS.ProcessEnv;
  /** Test seams: scripted exec/fetch for the backends. */
  github?: GitHubOptions | undefined;
  vercel?: VercelOptions | undefined;
}

const GITHUB_UNAVAILABLE =
  "GitHub is unavailable: `gh` is not installed or not logged in (run `gh auth login`) and GITHUB_TOKEN is not set.";
const VERCEL_UNAVAILABLE =
  "Vercel is unavailable: the `vercel` CLI is not usable and VERCEL_TOKEN is not set.";

const NEGATIVE_CACHE_MS = 60_000;

/** Resolves the real backend on first use (the detection spawns `gh`/`vercel`), once it works. */
function lazyBackend<B extends { name: string }>(
  resolve: () => Promise<B | null>,
  unavailable: string,
): () => Promise<B> {
  let cached: B | undefined;
  let missingUntil = 0;
  return async () => {
    if (cached) return cached;
    // A failed detection spawns the CLI again on every call; remember it for a minute.
    if (Date.now() < missingUntil) throw new Error(unavailable);
    const found = await resolve();
    if (!found) {
      missingUntil = Date.now() + NEGATIVE_CACHE_MS;
      throw new Error(unavailable);
    }
    cached = found;
    return found;
  };
}

/**
 * Registers gh_* tools when `gh` is on PATH or GITHUB_TOKEN is set, and vercel_*
 * tools when `vercel` is on PATH or VERCEL_TOKEN is set. Detection is a PATH
 * scan only; the backend itself is resolved on the first tool call. Risks are
 * the library's own (views R2, checks R0, create/comment/deploy R3).
 */
export function registerVcsTools(opts: VcsToolsOptions): void {
  const { registry, env } = opts;

  if (isOnPath("gh", env) || env.GITHUB_TOKEN || env.GH_TOKEN) {
    const get = lazyBackend<GitHubBackend>(
      () => resolveGitHubBackend({ env, ...opts.github }),
      GITHUB_UNAVAILABLE,
    );
    const backend: GitHubBackend = {
      name: "gh-cli",
      isAvailable: async () => {
        try {
          await get();
          return true;
        } catch {
          return false;
        }
      },
      viewPr: async (i) => (await get()).viewPr(i),
      viewIssue: async (i) => (await get()).viewIssue(i),
      getChecks: async (i) => (await get()).getChecks(i),
      createPr: async (i) => (await get()).createPr(i),
      createComment: async (i) => (await get()).createComment(i),
    };
    for (const tool of Object.values(createGitHubTools(backend))) {
      registry.register(wrapIntegrationTool(tool as never));
    }
  }

  if (isOnPath("vercel", env) || env.VERCEL_TOKEN) {
    const get = lazyBackend<VercelBackend>(
      () => resolveVercelBackend({ env, ...opts.vercel }),
      VERCEL_UNAVAILABLE,
    );
    const backend: VercelBackend = {
      name: "vercel-cli",
      isAvailable: async () => {
        try {
          await get();
          return true;
        } catch {
          return false;
        }
      },
      listProjects: async (i) => (await get()).listProjects(i),
      listDeployments: async (i) => (await get()).listDeployments(i),
      deploy: async (i) => (await get()).deploy(i),
    };
    for (const tool of Object.values(createVercelTools(backend))) {
      registry.register(wrapIntegrationTool(tool as never));
    }
  }
}
