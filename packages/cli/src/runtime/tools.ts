import * as path from "node:path";
import {
  computeProjectId,
  executeSkillLoad,
  loadNestedInstructionsFor,
  ProjectMemoryManager,
  persistSkillTrust,
  RepoMapIndex,
  type SessionStore,
  type SkillMeta,
  skillLoadContract,
  ToolRegistry,
} from "@rylow/core";
import type { Settings } from "@rylow/protocol";
import type { ResolvedSandbox } from "@rylow/sandbox";
import {
  type AskUserHandler,
  applyPatchContract,
  askUserContract,
  batchContract,
  deletePathContract,
  editFileContract,
  executeApplyPatch,
  executeAskUser,
  executeBatch,
  executeDeletePath,
  executeEditFile,
  executeGitCommit,
  executeGitDiff,
  executeGitLog,
  executeGitStatus,
  executeGitWorktree,
  executeGlob,
  executeGrep,
  executeListDir,
  executeMemoryWrite,
  executeMovePath,
  executeReadArtifact,
  executeReadFile,
  executeReadMany,
  executeRecall,
  executeRepoMap,
  executeRunCheck,
  executeShell,
  executeShellKill,
  executeShellOutput,
  executeShellStatus,
  executeTodoWrite,
  executeWriteFile,
  gitCommitContract,
  gitDiffContract,
  gitLogContract,
  gitStatusContract,
  gitWorktreeContract,
  globContract,
  grepContract,
  listDirContract,
  memoryWriteContract,
  movePathContract,
  readArtifactContract,
  readFileContract,
  readManyContract,
  recallContract,
  repoMapContract,
  runCheckContract,
  setShellClassifierOptions,
  shellContract,
  shellKillContract,
  shellOutputContract,
  shellStatusContract,
  todoWriteContract,
  writeFileContract,
} from "@rylow/tools";
import { type LspToolsOptions, registerLspTools } from "./lsp-tools.js";
import { McpController, mcpScopeFromOrigins } from "./mcp.js";
import {
  registerSemanticSearch,
  type SemanticHandle,
  type SemanticToolsOptions,
} from "./semantic-tools.js";
import { registerVcsTools, type VcsToolsOptions } from "./vcs-tools.js";
import { registerWebTools } from "./web-tools.js";

/**
 * Creates a standard ToolRegistry populated with Rylow's canonical built-in tools.
 */
export interface DefaultToolRegistryOptions {
  /** settings.permissions.allowSecretRead: secret-file globs read_file may return. */
  allowSecretRead?: string[] | undefined;
  /**
   * Nested instructions injection point. Called with the absolute path of a file read_file or
   * edit_file just touched; return the instructions of that directory's AGENTS.md / CLAUDE.md
   * (once per directory) or undefined. Build it from core's loadNestedInstructionsFor so the
   * tools package never imports core.
   */
  nestedInstructions?: ((absTarget: string) => Promise<string | undefined>) | undefined;
  /** True when the active model accepts images (capability flag); read_file then attaches small images. */
  supportsVision?: (() => boolean) | undefined;
  /** settings.permissions.additionalDirectories: extra roots read_file and read_many may read. */
  additionalDirectories?: string[] | undefined;
  /** Resolved OS sandbox (settings.sandbox); shell and run_check run inside it when active. */
  sandbox?: ResolvedSandbox | undefined;
  /** settings.shell: extra environment variable names the shell may inherit, and its output cap. */
  shell?:
    | {
        envAllowlist?: string[] | undefined;
        maxOutputBytes?: number | undefined;
        windowsShell?: string | undefined;
      }
    | undefined;
  /** Asks the person about an untrusted skill the model wants to load; absent means deny. */
  confirmSkill?: SkillConfirm | undefined;
  /** Asks the person a question (the ask_user tool); absent means every question is skipped. */
  askUser?: AskUserHandler | undefined;
  /** settings.shell.safeCommands / dangerousCommands: command-name overrides for the shell risk classifier. */
  shellCommands?:
    | { safeCommands?: string[] | undefined; dangerousCommands?: string[] | undefined }
    | undefined;
  /** Workspace root, for the skills trust lockfile. */
  workspaceRoot?: string | undefined;
}

/** Answer of the skill approval prompt: run once, run and remember the trust, or deny. */
export type SkillConfirm = (skill: SkillMeta) => Promise<{ approved: boolean; trust?: boolean }>;

/** Home directory the skills lockfile and discovery use (same as `rylow skills`). */
export function skillsUserHome(): string | undefined {
  return process.env.HOME ?? process.env.USERPROFILE ?? undefined;
}

/** Sandbox options shared by every command-running tool (shell, run_check). */
function sandboxRunOptions(sandbox: ResolvedSandbox | undefined) {
  if (!sandbox || sandbox.setting === "off") return {};
  return {
    sandboxed: sandbox.active || sandbox.failClosed,
    sandboxProvider: sandbox.provider,
    requireSandbox: sandbox.failClosed,
    sandboxNetwork: sandbox.effectiveNetwork,
  };
}

export function createDefaultToolRegistry(opts: DefaultToolRegistryOptions = {}): ToolRegistry {
  const readOptions = {
    allowSecretRead: opts.allowSecretRead,
    additionalDirectories: opts.additionalDirectories,
  };
  if (opts.shellCommands) setShellClassifierOptions(opts.shellCommands);
  const registry = new ToolRegistry();

  registry.register({
    contract: readFileContract,
    execute: (input, ctx) =>
      executeReadFile(input, ctx.projectRoot, {
        ...readOptions,
        allowImages: opts.supportsVision?.() ?? false,
        nestedInstructions: opts.nestedInstructions,
      }),
  });

  registry.register({
    contract: readManyContract,
    execute: (input, ctx) => executeReadMany(input, ctx.projectRoot, readOptions),
  });

  registry.register({
    contract: listDirContract,
    execute: (input, ctx) => executeListDir(input, ctx.projectRoot),
  });

  registry.register({
    contract: globContract,
    execute: (input, ctx) => executeGlob(input, ctx.projectRoot, { signal: ctx.signal }),
  });

  registry.register({
    contract: grepContract,
    execute: (input, ctx) => executeGrep(input, ctx.projectRoot, { signal: ctx.signal }),
  });

  registry.register({
    contract: writeFileContract,
    execute: (input, ctx) => executeWriteFile(input, ctx.projectRoot),
  });

  registry.register({
    contract: editFileContract,
    execute: (input, ctx) =>
      executeEditFile(input, ctx.projectRoot, { nestedInstructions: opts.nestedInstructions }),
  });

  registry.register({
    contract: applyPatchContract,
    execute: (input, ctx) => executeApplyPatch(input, ctx.projectRoot),
  });

  registry.register({
    contract: movePathContract,
    execute: (input, ctx) => executeMovePath(input, ctx.projectRoot),
  });

  registry.register({
    contract: deletePathContract,
    execute: (input, ctx) => executeDeletePath(input, ctx.projectRoot),
  });

  registry.register({
    contract: shellContract,
    execute: (input, ctx) =>
      executeShell(input, ctx.projectRoot, {
        sessionId: ctx.session?.sessionId,
        signal: ctx.signal,
        onOutput: ctx.onOutput,
        ...(opts.shell?.envAllowlist?.length ? { envPassthrough: opts.shell.envAllowlist } : {}),
        ...(opts.shell?.maxOutputBytes ? { maxOutputBytes: opts.shell.maxOutputBytes } : {}),
        ...(opts.shell?.windowsShell ? { windowsShell: opts.shell.windowsShell } : {}),
        ...sandboxRunOptions(opts.sandbox),
      }),
  });

  registry.register({
    contract: shellStatusContract,
    execute: async (input) => executeShellStatus(input),
  });

  registry.register({
    contract: shellOutputContract,
    execute: async (input) => executeShellOutput(input),
  });

  registry.register({
    contract: shellKillContract,
    execute: (input) => executeShellKill(input),
  });

  // Commits run outside the sandbox (it keeps .git read-only), hooks off, secret scan on.
  registry.register({
    contract: gitCommitContract,
    execute: (input, ctx) => executeGitCommit(input, ctx.projectRoot),
  });

  registry.register({
    contract: gitStatusContract,
    execute: (input, ctx) => executeGitStatus(input, ctx.projectRoot),
  });

  registry.register({
    contract: gitDiffContract,
    execute: (input, ctx) => executeGitDiff(input, ctx.projectRoot),
  });

  registry.register({
    contract: gitLogContract,
    execute: (input, ctx) => executeGitLog(input, ctx.projectRoot),
  });

  registry.register({
    contract: gitWorktreeContract,
    execute: (input, ctx) => executeGitWorktree(input, ctx.projectRoot),
  });

  // Two parallel skill_load calls would open two prompts at once and hang: ask one at a time.
  let skillPromptQueue: Promise<unknown> = Promise.resolve();
  const confirmSkill = opts.confirmSkill;
  const askOneAtATime: SkillConfirm | undefined = confirmSkill
    ? (skill) => {
        const run = skillPromptQueue.then(() => confirmSkill(skill));
        skillPromptQueue = run.catch(() => undefined);
        return run;
      }
    : undefined;

  registry.register({
    contract: skillLoadContract,
    execute: (input, ctx) =>
      executeSkillLoad(input, {
        workspaceRoot: ctx.projectRoot,
        userHome: skillsUserHome(),
        onApprovalPrompt: askOneAtATime
          ? async (skill) => {
              const answer = await askOneAtATime(skill);
              if (answer.approved && answer.trust) {
                await persistSkillTrust(skill, "trusted", {
                  workspaceRoot: ctx.projectRoot,
                  userHome: skillsUserHome(),
                });
              }
              return { approved: answer.approved };
            }
          : undefined,
      }),
  });

  registry.register({
    contract: todoWriteContract,
    execute: (input) => executeTodoWrite(input),
  });

  registry.register({
    contract: askUserContract,
    execute: (input, ctx) => executeAskUser(input, { ask: opts.askUser, signal: ctx.signal }),
  });

  registry.register({
    contract: memoryWriteContract,
    execute: (input, ctx) =>
      executeMemoryWrite(input, {
        proposeFact: async (inp) => {
          const res = await ProjectMemoryManager.proposeFact(ctx.projectRoot, {
            kind: inp.kind,
            text: inp.text,
            rationale: inp.rationale,
            anchors: inp.sources.map((s) => ({ path: s })),
            source: { session: ctx.session.sessionId, by: "model" },
            supersedes: inp.supersedes,
          });
          return {
            id: res.fact.id,
            status: res.fact.status as "proposed" | "accepted",
            message: res.reason,
          };
        },
      }),
  });

  registry.register({
    contract: batchContract,
    execute: (input, ctx) =>
      executeBatch(input, {
        executeTool: async (name, toolInput) => {
          const tool = registry.get(name);
          if (!tool) {
            return { ok: false, error: `Tool '${name}' not found` };
          }
          // Validate like a direct call so schema defaults (e.g. grep mode) are applied.
          const parsed = tool.contract.inputSchema.safeParse(toolInput);
          if (!parsed.success) {
            return {
              ok: false,
              error: `Invalid input for ${name}: ${parsed.error.message}`,
              code: "INVALID_INPUT",
            };
          }
          return tool.execute(parsed.data, ctx);
        },
        getToolRisk: (name, toolInput) => {
          const tool = registry.get(name);
          if (!tool) return undefined;
          const parsed = tool.contract.inputSchema.safeParse(toolInput);
          return {
            risk:
              (parsed.success
                ? tool.contract.riskOf?.(parsed.data, { workspaceRoot: ctx.projectRoot })
                : undefined) ?? tool.contract.risk,
            concurrencySafe: tool.contract.concurrencySafe ?? false,
          };
        },
      }),
  });

  registry.register({
    contract: readArtifactContract,
    execute: (input, ctx) =>
      executeReadArtifact(input, { readArtifact: (id) => ctx.session.readArtifact(id) }),
  });

  registry.register({
    contract: recallContract,
    execute: (input, ctx) => {
      const recallCtx = ctx.sessionIndex
        ? {
            searchRecall: (opts: {
              query: string;
              kinds?: string[] | undefined;
              limit?: number | undefined;
              around?: string | undefined;
            }) => {
              const res = ctx.sessionIndex?.searchRecall({
                ...opts,
                sessionId: ctx.session?.sessionId,
              });
              return res ?? { hits: [] };
            },
          }
        : undefined;
      return executeRecall(input, recallCtx);
    },
  });

  registry.register({
    contract: runCheckContract,
    execute: (input, ctx) =>
      executeRunCheck(input, ctx.projectRoot, {
        signal: ctx.signal,
        ...sandboxRunOptions(opts.sandbox),
      }),
  });

  const repoMapIndex = new RepoMapIndex();
  // The index keeps one file cache and prunes it per build, so two builds must not overlap.
  let repoMapQueue: Promise<unknown> = Promise.resolve();

  registry.register({
    contract: repoMapContract,
    execute: (input, ctx) =>
      executeRepoMap(input, ctx.projectRoot, {
        buildRepoMap: (opts) => {
          const relPath = path.relative(ctx.projectRoot, opts.targetPath);
          const run = repoMapQueue.then(() =>
            repoMapIndex.buildRepoMap(ctx.projectRoot, {
              path: relPath === "" ? "." : relPath,
              query: opts.query,
              maxTokens: opts.maxTokens,
              // Ctrl+C stops the walk, and a huge repo is capped.
              signal: ctx.signal,
              maxFiles: 20_000,
            }),
          );
          repoMapQueue = run.catch(() => undefined);
          return run;
        },
      }),
  });

  return registry;
}

export { type IntegrationToolDef, wrapIntegrationTool } from "./integration-tool.js";

export interface ToolRegistryRuntime {
  workspaceRoot: string;
  settings: Settings;
  session: SessionStore;
  /** Phase 10: recall index. */
  sessionIndex?: unknown;
  onWarning: (msg: string) => void;
  /** Resolved OS sandbox for shell/run_check. */
  sandbox?: ResolvedSandbox | undefined;
  /** Settings origins; decide which MCP servers come from untrusted project config. */
  origins?: Map<string, { scope: string }> | undefined;
  /** Whether the workspace is trusted (project MCP servers never start otherwise). */
  trusted?: boolean | undefined;
  projectId?: string | undefined;
  rylowHome?: string | undefined;
  /** Environment for key detection (defaults to process.env). */
  env?: NodeJS.ProcessEnv | undefined;
  /** Injected fetch for web tools (tests); real network otherwise. */
  fetchFn?: typeof fetch | undefined;
  confirmSkill?: SkillConfirm | undefined;
  askUser?: AskUserHandler | undefined;
  lookupFn?: ((hostname: string) => Promise<{ address: string; family: number }[]>) | undefined;
  /** Test seam: scripted language-server spawn (no real process). */
  lspSpawnClientFn?: LspToolsOptions["spawnClientFn"];
  /** Test seams for the GitHub/Vercel backends (scripted exec/fetch). */
  github?: VcsToolsOptions["github"];
  vercel?: VcsToolsOptions["vercel"];
  /** Embeddings for semantic_search (settings.context.semanticIndex.provider); BM25-only when absent. */
  embedFn?: SemanticToolsOptions["embed"];
  /** Per-server MCP startup timeout (default 10 s). */
  mcpStartTimeoutMs?: number | undefined;
  /** When true, starts MCP servers without awaiting them during registry construction. */
  deferMcpStart?: boolean | undefined;
  /** When true, skips starting MCP servers (e.g. fast greeting-only headless run). */
  skipMcpStartup?: boolean | undefined;
}

export interface BuiltToolRegistry {
  registry: ToolRegistry;
  /** Background semantic index (undefined unless context.semanticIndex.enabled). */
  semantic?: SemanticHandle | undefined;
  /** MCP lifecycle and status (always present; has no servers when none are configured). */
  mcp: McpController;
  /** Resolves once initial MCP startup has settled (immediate when deferred or skipped). */
  mcpReady: Promise<void>;
  /** Stops MCP servers and language servers. Idempotent. */
  dispose: () => Promise<void>;
}

/**
 * Builds the full tool registry for a session: the built-in tools plus every
 * integration that is configured and available (MCP, web, LSP, GitHub, ...).
 * Interactive and headless modes both get their registry from here.
 */
export async function createToolRegistry(rt: ToolRegistryRuntime): Promise<BuiltToolRegistry> {
  const registry = createDefaultToolRegistry({
    allowSecretRead: rt.settings.permissions.allowSecretRead,
    additionalDirectories: rt.settings.permissions.additionalDirectories,
    shellCommands: {
      safeCommands: rt.settings.shell.safeCommands,
      dangerousCommands: rt.settings.shell.dangerousCommands,
    },
    sandbox: rt.sandbox,
    shell: rt.settings.shell,
    confirmSkill: rt.confirmSkill,
    askUser: rt.askUser,
    // Instruction files in nested folders (AGENTS.md / CLAUDE.md) join the first read or edit there.
    nestedInstructions: (() => {
      const loaded = new Set<string>();
      return async (absTarget: string) =>
        (await loadNestedInstructionsFor(rt.workspaceRoot, absTarget, loaded, {
          trusted: rt.trusted !== false,
        })) || undefined;
    })(),
  });
  const disposers: Array<() => Promise<void>> = [];
  let disposed = false;

  const mcp = new McpController({
    registry,
    settings: rt.settings,
    workspaceRoot: rt.workspaceRoot,
    projectId: rt.projectId ?? computeProjectId(rt.workspaceRoot),
    workspaceTrusted: rt.trusted !== false,
    scopeOf: (name) => mcpScopeFromOrigins(rt.origins, name),
    onWarning: rt.onWarning,
    startTimeoutMs: rt.mcpStartTimeoutMs,
    rylowHome: rt.rylowHome,
  });
  registerWebTools({
    registry,
    settings: rt.settings,
    env: rt.env ?? process.env,
    onWarning: rt.onWarning,
    fetchFn: rt.fetchFn,
    lookupFn: rt.lookupFn,
  });

  registerVcsTools({
    registry,
    env: rt.env ?? process.env,
    github: rt.github,
    vercel: rt.vercel,
  });

  const lsp = registerLspTools({
    registry,
    settings: rt.settings,
    workspaceRoot: rt.workspaceRoot,
    env: rt.env,
    spawnClientFn: rt.lspSpawnClientFn,
  });
  if (lsp) disposers.push(() => lsp.shutdownAll());

  const semantic = registerSemanticSearch({
    registry,
    settings: rt.settings,
    workspaceRoot: rt.workspaceRoot,
    embed: rt.embedFn,
  });
  if (semantic) disposers.push(() => semantic.dispose());

  let mcpReady: Promise<void> = Promise.resolve();
  if (!rt.skipMcpStartup) {
    if (rt.deferMcpStart) {
      mcpReady = mcp.start().catch((err: unknown) => {
        rt.onWarning(`MCP startup failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    } else {
      await mcp.start();
    }
  }
  // mcpReady never rejects (deferred startup failures are turned into warnings above).
  disposers.push(() => mcpReady.then(() => mcp.dispose()));

  return {
    registry,
    mcp,
    mcpReady,
    semantic,
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      for (const d of disposers.reverse()) await d().catch(() => {});
    },
  };
}
