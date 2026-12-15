import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import {
  applyProviderSettings,
  createAutoModelClient,
  DEFAULT_OLLAMA_NUM_CTX,
  defaultRegistry,
  ModelCatalog,
  type ModelClient,
  type ModelInfo,
  ollamaContextLength,
  ollamaHost,
  onCredentialResolved,
  type ProviderRegistry,
  resolveModelInfo,
} from "@rylow/ai";
import {
  appendCompactedEvent,
  buildSystemPrompt,
  CheckpointManager,
  type ContextBudgeterSettings,
  compactSession,
  computeProjectId,
  createLoopSubagentRunner,
  createModelSummarizer,
  createOrchestratorTools,
  currentGitBranch,
  gatherSystemPromptInput,
  loadSettings,
  Orchestrator,
  PolicyEngine,
  type PolicyRule,
  RepoMapIndex,
  type SandboxContext,
  SessionIndexer,
  SessionStore,
  type SettingsOrigin,
  SqliteSessionIndex,
  type SubagentParentPolicy,
  type SummarizerFn,
  type ToolRegistry,
  WorkspaceTrustStore,
} from "@rylow/core";
import {
  type ApprovalMode,
  createRylowError,
  ErrorCode,
  type PerfTrace,
  type Settings,
} from "@rylow/protocol";
import {
  canonicalWorkspaceRoot,
  defaultRedactor,
  pruneTrash,
  type ResolvedSandbox,
  resolveSandbox,
} from "@rylow/sandbox";
import { loadUserThemes, type Theme } from "@rylow/tui";
import { createEmbedFn } from "./embeddings.js";
import { type McpController, mcpScopeFromOrigins } from "./mcp.js";
import { createToolRegistry } from "./tools.js";

export const VALID_MODES: readonly ApprovalMode[] = ["plan", "ask", "auto-edit", "auto", "yolo"];

export const NO_MODEL_MESSAGE =
  'No model configured. Run "rylow" to set up, or pass --model provider/model.';

export interface RuntimeFlags {
  model?: string | undefined;
  mode?: ApprovalMode | string | undefined;
  theme?: string | undefined;
  effort?: string | undefined;
  apiKey?: string | undefined;
}

export interface CreateRuntimeOptions {
  cwd: string;
  flags?: RuntimeFlags | undefined;
  resumeSessionId?: string | undefined;
  /** Directory holding session folders (default: RYLOW_HOME/sessions). */
  sessionsBaseDir?: string | undefined;
  /** Asks the person about an untrusted skill the model wants to load (interactive only). */
  confirmSkill?: import("./tools.js").SkillConfirm | undefined;
  /** Throw MODEL_UNRESOLVED (before creating a session) when no model resolves. */
  requireModel?: boolean | undefined;
  /** Environment used for RYLOW_* overrides (defaults to process.env). */
  env?: NodeJS.ProcessEnv | undefined;
  /** Rylow home dir holding settings.json (defaults to process.env.RYLOW_HOME or ~/.rylow). */
  rylowHome?: string | undefined;
  /** Path of the managed (admin) settings file; defaults to the OS location. */
  managedSettingsPath?: string | undefined;
  registry?: ProviderRegistry | undefined;
  catalog?: ModelCatalog | undefined;
  /** fetch used for local Ollama discovery and by the model client. */
  fetchFn?: typeof fetch | undefined;
  /** Pre-built parts (tests and embedders); built from settings when omitted. */
  modelClient?: ModelClient | undefined;
  toolRegistry?: ToolRegistry | undefined;
  session?: SessionStore | undefined;
  checkpoints?: CheckpointManager | undefined;
  /** Overrides the stored workspace-trust answer (tests and embedders). */
  trusted?: boolean | undefined;
  /** Opt-in monotonic performance tracer. */
  perf?: PerfTrace | undefined;
  /** Defers MCP server startup so interactive UI can render its first frame immediately. */
  deferMcpStart?: boolean | undefined;
  /** Skips MCP server startup altogether (e.g. headless greeting fast path). */
  skipMcpStartup?: boolean | undefined;
}

/** Live values the interactive app (or headless run) feeds to subagents so they follow the parent. */
export interface AgentSource {
  model?: (() => string) | undefined;
  mode?: (() => ApprovalMode) | undefined;
  rules?: (() => PolicyRule[]) | undefined;
}

export interface Runtime {
  /** Canonical (realpath) workspace root. */
  workspaceRoot: string;
  settings: Settings;
  settingsWarnings: string[];
  /**
   * Whether the user trusts this folder (~/.rylow/trust.json). Untrusted
   * folders ignore project settings that loosen permissions, and the loop
   * runs at most in "ask" mode.
   */
  trusted: boolean;
  /** False until the user has answered the trust question for this folder. */
  trustDecided: boolean;
  /** Persists the user's trust answer; trusting reloads the project settings. */
  setTrusted(trusted: boolean): Promise<void>;
  /** "provider/model-id", or "" when no model could be resolved. */
  model: string;
  /** Catalog or synthesized metadata for `model`; undefined when `model` is "". */
  modelInfo: ModelInfo | undefined;
  /** Metadata for any model ref (e.g. after /model switches models mid-session). */
  modelInfoFor(model: string): ModelInfo | undefined;
  mode: ApprovalMode;
  effort?: string | undefined;
  theme: string;
  /** Custom themes from `<rylowHome>/themes/*.json` (invalid files are skipped with a warning). */
  customThemes: Theme[];
  /** Current git branch resolved at startup (undefined outside a git repo). */
  gitBranch?: string | undefined;
  rylowHome: string;
  modelClient: ModelClient;
  registry: ProviderRegistry;
  catalog: ModelCatalog;
  toolRegistry: ToolRegistry;
  /** MCP lifecycle/status; undefined when a custom toolRegistry was injected. */
  mcp: McpController | undefined;
  /** Waits for any deferred MCP server startup to finish (immediate if eager/skipped). */
  waitForMcp(): Promise<void>;
  /** Opt-in monotonic latency tracer attached to this runtime. */
  perf?: PerfTrace | undefined;
  /** OS sandbox decision for this session (settings.sandbox.enabled). */
  sandbox: ResolvedSandbox;
  /** Sandbox facts for the approval policy (auto mode runs R2 unprompted only when active). */
  sandboxContext: SandboxContext;
  session: SessionStore;
  checkpoints: CheckpointManager;
  /**
   * Context-management inputs for runAgent: settings.context limits and, when
   * settings.model.summarize names a model, a summarizer that uses it. Without
   * one the loop summarizes with the run's own model.
   */
  contextDeps(): {
    contextSettings: ContextBudgeterSettings;
    summarizer?: SummarizerFn;
    sessionIndex?: SqliteSessionIndex;
    repoMap?: () => Promise<string | undefined>;
  };
  /**
   * Subagent orchestrator behind delegate/agent_wait/agent_cancel; undefined when
   * agents are disabled (settings.agents.enabled=false) or a custom toolRegistry was injected.
   */
  orchestrator: Orchestrator | undefined;
  /**
   * Tells subagents which model, approval mode and rules the parent runs with right
   * now (the app changes them mid-session). Without it they follow runtime.model,
   * runtime.mode and the settings rules.
   */
  setAgentSource(source: AgentSource): void;
  /** Persistent recall index (~/.rylow/index.db); undefined when node:sqlite/FTS5 is unavailable. */
  sessionIndex: SqliteSessionIndex | undefined;
  /**
   * Summarizes older turns of the current session with the summarizer model
   * (settings.model.summarize, else `model`). Returns a one-line result.
   * Throws when the summarizer call fails; the history is then unchanged.
   */
  compactNow(opts: { model?: string | undefined; focus?: string | undefined }): Promise<string>;
  /** The real system prompt (OS, shell, AGENTS.md, skills, memory, mode rules). */
  systemPrompt: string;
  /**
   * Rebuilds systemPrompt, e.g. after /mode or /model changes, /init writes
   * AGENTS.md, or /memory adds a fact. Returns the new prompt.
   */
  refreshSystemPrompt(update?: { mode?: ApprovalMode; model?: string }): Promise<string>;
  dispose(): Promise<void>;
}

/** True when a settings key was set by a real layer (user/project/env/...), not defaults. */
function isExplicit(origins: Map<string, SettingsOrigin>, keyPath: string): boolean {
  const origin = origins.get(keyPath);
  return origin !== undefined && origin.scope !== "defaults";
}

/** Throws a CONFIG_INVALID error listing the valid modes when `mode` is unknown. */
export function validateMode(mode: string): ApprovalMode {
  if ((VALID_MODES as readonly string[]).includes(mode)) return mode as ApprovalMode;
  throw createRylowError({
    code: ErrorCode.CONFIG_INVALID,
    class: "config",
    userMessage: `Invalid approval mode '${mode}'. Valid modes: ${VALID_MODES.join(", ")}`,
  });
}

/**
 * Asks a local Ollama server for its installed models (1 s timeout).
 * Returns "ollama/<first model>" or undefined when Ollama is not reachable.
 */
async function discoverOllamaModel(
  registry: ProviderRegistry,
  fetchFn: typeof fetch,
): Promise<string | undefined> {
  const def = registry.get("ollama");
  if (!def) return undefined;
  const base = def.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
  try {
    const res = await fetchFn(`${base}/api/tags`, { signal: AbortSignal.timeout(1000) });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { models?: Array<{ name?: string }> };
    const first = body.models?.find((m) => typeof m.name === "string" && m.name.length > 0);
    return first?.name ? `ollama/${first.name}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Sets an Ollama model's context window to what will actually be used:
 * min(the model's real context length from /api/show, num_ctx Rylow sends).
 * Uses the discovery cache when it knows the model; otherwise asks the server
 * (1 s timeout). Leaves the conservative default when Ollama is unreachable.
 */
async function applyOllamaContext(
  info: ModelInfo,
  registry: ProviderRegistry,
  catalog: ModelCatalog,
  fetchFn: typeof fetch,
): Promise<void> {
  const def = registry.get("ollama");
  if (!def) return;
  const numCtx = def.numCtx ?? DEFAULT_OLLAMA_NUM_CTX;
  const name = info.id.slice("ollama/".length);
  let real = catalog.getModel(info.id)?.contextWindow ?? null;
  if (!real) {
    try {
      const res = await fetchFn(`${ollamaHost(def.baseUrl)}/api/show`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: name }),
        signal: AbortSignal.timeout(1000),
      });
      if (res.ok) real = ollamaContextLength(await res.json());
    } catch {
      // Unreachable: keep the conservative default window.
    }
  }
  if (real) info.contextWindow = Math.min(real, numCtx);
}

/**
 * Resolves the main model ref. Precedence:
 * flag -> RYLOW_MODEL -> settings model.main (when set by the user) ->
 * default model of the first provider with credentials -> first local Ollama model -> "".
 */
export async function resolveModel(input: {
  flags: RuntimeFlags;
  env: NodeJS.ProcessEnv;
  settings: Settings;
  origins: Map<string, SettingsOrigin>;
  registry: ProviderRegistry;
  catalog: ModelCatalog;
  fetchFn: typeof fetch;
  perf?: PerfTrace | undefined;
}): Promise<string> {
  const { flags, env, settings, origins, registry, catalog, fetchFn, perf } = input;
  if (flags.model) return flags.model;
  if (env.RYLOW_MODEL) return env.RYLOW_MODEL;
  if (isExplicit(origins, "model.main") && settings.model.main) return settings.model.main;

  // Check candidate credentials concurrently while preserving exact provider precedence.
  const candidates = registry
    .list()
    .filter((def) => def.authType !== "none" && def.id !== "gemini");
  const resolvedKeys = await Promise.all(
    candidates.map((def) => registry.resolveApiKeyAsync(def.id, flags.apiKey)),
  );
  for (let i = 0; i < candidates.length; i++) {
    const def = candidates[i];
    if (!def || !resolvedKeys[i]) continue;
    const ref = catalog.defaultFor(def.id);
    if (ref) return ref;
  }

  const stopOllama = perf?.startTimer("ollama_discovery");
  const ollamaModel = await discoverOllamaModel(registry, fetchFn);
  stopOllama?.();
  return ollamaModel ?? "";
}

/**
 * Builds the runtime shared by interactive and headless mode: loads settings,
 * resolves model/mode/effort/theme, and constructs the model client, tool registry,
 * session store, checkpoint manager and system prompt.
 */
let redactionWired = false;

/**
 * Registers every resolved API key (env, keychain, credentials file, flag)
 * with the secret redactor, so keys loaded from the store are redacted from
 * tool output and logs too. Idempotent.
 */
export function wireCredentialRedaction(): void {
  if (redactionWired) return;
  redactionWired = true;
  onCredentialResolved((providerId, value) => {
    defaultRedactor.registerSecret(`${providerId.toUpperCase()}_CREDENTIAL`, value);
  });
}

export async function createRuntime(opts: CreateRuntimeOptions): Promise<Runtime> {
  const perf = opts.perf;
  const stopRuntimeTotal = perf?.startTimer("runtime_total");
  wireCredentialRedaction();
  const flags = opts.flags ?? {};
  const env = opts.env ?? process.env;

  const stopCanon = perf?.startTimer("canonicalize");
  const workspaceRoot = canonicalWorkspaceRoot(path.resolve(opts.cwd));
  stopCanon?.();
  const rylowHome = opts.rylowHome ?? process.env.RYLOW_HOME ?? path.join(os.homedir(), ".rylow");

  const stopTrust = perf?.startTimer("trust_store");
  const trustStore = new WorkspaceTrustStore({ trustFilePath: path.join(rylowHome, "trust.json") });
  await trustStore.load();
  stopTrust?.();
  const trusted = opts.trusted ?? trustStore.isTrusted(workspaceRoot);
  const trustDecided = opts.trusted !== undefined || trustStore.hasDecision(workspaceRoot);

  const readSettings = (asTrusted: boolean) =>
    loadSettings({
      workspaceRoot,
      homeDir: rylowHome,
      env,
      managedPath: opts.managedSettingsPath,
      trusted: asTrusted,
    });
  const stopSettings = perf?.startTimer("settings");
  const { settings, origins, warnings: settingsWarnings } = await readSettings(trusted);
  stopSettings?.();

  const registry = opts.registry ?? defaultRegistry;
  // settings.providers: base-URL overrides for built-ins and custom providers
  // (`rylow provider add`). Insecure URLs are skipped with a warning.
  settingsWarnings.push(...applyProviderSettings(registry, settings));

  // Prune old trash asynchronously so startup never waits on filesystem housekeeping.
  const trashPrunePromise = pruneTrash(workspaceRoot).catch((err: Error) => {
    settingsWarnings.push(`Could not prune .rylow/trash: ${err.message}`);
  });

  const catalog = opts.catalog ?? new ModelCatalog({ registry, loadCache: true });

  // The schema defaults permissions.mode to "auto-edit"; only a mode the user
  // actually configured counts, otherwise the safe default is "ask".
  let mode = validateMode(
    flags.mode ?? (isExplicit(origins, "permissions.mode") ? settings.permissions.mode : "ask"),
  );
  if (mode === "yolo" && !settings.permissions.allowYolo) {
    const message =
      "Mode 'yolo' is disabled. Set permissions.allowYolo=true in ~/.rylow/settings.json to enable it.";
    if (flags.mode !== undefined) {
      throw createRylowError({
        code: ErrorCode.CONFIG_INVALID,
        class: "config",
        userMessage: message,
      });
    }
    // A saved permissions.mode=yolo falls back to the safe default instead of bricking startup.
    settingsWarnings.push(`${message} Using 'ask'.`);
    mode = "ask";
  }

  const stopModelResolve = perf?.startTimer("model_resolve");
  const model = await resolveModel({
    flags,
    env,
    settings,
    origins,
    registry,
    catalog,
    fetchFn: opts.fetchFn ?? globalThis.fetch,
    perf,
  });
  stopModelResolve?.();
  if (!model && opts.requireModel) {
    await trashPrunePromise;
    stopRuntimeTotal?.();
    throw createRylowError({
      code: ErrorCode.MODEL_UNRESOLVED,
      class: "config",
      userMessage: NO_MODEL_MESSAGE,
    });
  }
  const stopModelInfo = perf?.startTimer("model_info");
  const modelInfo = model ? resolveModelInfo(model, catalog, registry) : undefined;
  if (modelInfo && modelInfo.provider === "ollama") {
    await applyOllamaContext(modelInfo, registry, catalog, opts.fetchFn ?? globalThis.fetch);
  }
  stopModelInfo?.();

  const effort =
    flags.effort ??
    settings.model.effort ??
    (isExplicit(origins, "effort") ? settings.effort : undefined);
  const theme = flags.theme ?? settings.ui.theme;

  const modelClient =
    opts.modelClient ??
    createAutoModelClient({
      registry,
      catalog,
      ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
      connectTimeoutMs: settings.network.connectTimeoutMs,
      firstChunkTimeoutMs: settings.network.firstChunkTimeoutMs,
      idleTimeoutMs: settings.network.idleTimeoutMs,
      requestTimeoutMs: settings.network.requestTimeoutMs,
    });

  const projectId = computeProjectId(workspaceRoot);

  // Run independent startup operations in parallel: theme loading, sandbox probe,
  // session store opening/creation, and git branch detection.
  const [userThemes, sandbox, session, gitBranch] = await Promise.all([
    perf?.measure("themes", () => loadUserThemes(rylowHome)) ??
      Promise.resolve(loadUserThemes(rylowHome)),
    perf?.measure("sandbox_probe", () =>
      resolveSandbox({
        setting: settings.sandbox.enabled,
        network: settings.sandbox.network,
      }),
    ) ??
      resolveSandbox({
        setting: settings.sandbox.enabled,
        network: settings.sandbox.network,
      }),
    perf
      ? perf.measure("session_store", () =>
          opts.session
            ? Promise.resolve(opts.session)
            : opts.resumeSessionId
              ? SessionStore.open({
                  projectId,
                  sessionId: opts.resumeSessionId,
                  baseDir: opts.sessionsBaseDir,
                })
              : SessionStore.create({
                  projectRoot: workspaceRoot,
                  model,
                  mode,
                  baseDir: opts.sessionsBaseDir,
                }),
        )
      : opts.session
        ? Promise.resolve(opts.session)
        : opts.resumeSessionId
          ? SessionStore.open({
              projectId,
              sessionId: opts.resumeSessionId,
              baseDir: opts.sessionsBaseDir,
            })
          : SessionStore.create({
              projectRoot: workspaceRoot,
              model,
              mode,
              baseDir: opts.sessionsBaseDir,
            }),
    perf?.measure("git_branch", () => currentGitBranch(workspaceRoot)) ??
      currentGitBranch(workspaceRoot),
  ]);

  settingsWarnings.push(...userThemes.warnings);
  for (const note of sandbox.notes) {
    if (sandbox.setting === "on" || sandbox.active) settingsWarnings.push(note);
  }
  const sandboxContext: SandboxContext = {
    active: sandbox.active,
    kind: sandbox.kind,
    network: sandbox.effectiveNetwork,
    failClosed: sandbox.failClosed,
  };
  const checkpoints = opts.checkpoints ?? new CheckpointManager({ workspaceRoot, projectId });

  // Recall index: one persistent DB shared by sessions, kept live by the session store.
  const stopSqlite = perf?.startTimer("sqlite_index");
  let sessionIndex: SqliteSessionIndex | undefined;
  try {
    if (SqliteSessionIndex.isAvailable()) {
      await fsp.mkdir(rylowHome, { recursive: true });
      sessionIndex = new SqliteSessionIndex(path.join(rylowHome, "index.db"));
      new SessionIndexer(sessionIndex, session, (msg) => settingsWarnings.push(msg)).attach();
    } else {
      settingsWarnings.push(
        "Recall index unavailable: node:sqlite with FTS5 is missing on this Node.",
      );
    }
  } catch (err) {
    sessionIndex = undefined;
    settingsWarnings.push(
      `Recall index could not be opened: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  stopSqlite?.();

  // Built-in tools plus every configured integration (MCP, web, LSP, ...).
  const stopToolReg = perf?.startTimer("tool_registry");
  const built = opts.toolRegistry
    ? undefined
    : await createToolRegistry({
        workspaceRoot,
        settings,
        session,
        sandbox,
        origins,
        trusted,
        projectId,
        rylowHome,
        env,
        deferMcpStart: opts.deferMcpStart,
        skipMcpStartup: opts.skipMcpStartup,
        embedFn: settings.context.semanticIndex.provider
          ? createEmbedFn({
              registry,
              provider: settings.context.semanticIndex.provider,
              model: settings.context.semanticIndex.model,
              fetchFn: opts.fetchFn,
            })
          : undefined,
        confirmSkill: opts.confirmSkill,
        onWarning: (msg) => settingsWarnings.push(msg),
      });
  stopToolReg?.();
  const toolRegistry = opts.toolRegistry ?? (built as NonNullable<typeof built>).registry;

  // Subagents: a real orchestrator whose runner is a runAgent loop on the same model
  // client, policy and tool implementations as the main agent.
  let agentSource: AgentSource = {};
  let orchestrator: Orchestrator | undefined;
  const parentPolicy = (): SubagentParentPolicy => ({
    mode: agentSource.mode?.() ?? runtime.mode,
    rules: agentSource.rules?.() ?? runtime.settings.permissions.rules ?? [],
    trusted: runtime.trusted,
    sandbox: runtime.sandboxContext,
    allowYolo: runtime.settings.permissions.allowYolo,
  });
  if (built && settings.agents.enabled !== false) {
    const agentSettings = settings.agents;
    orchestrator = new Orchestrator({
      workspaceRoot,
      sessionStore: session,
      sessionId: session.getState().meta.id,
      checkpointManager: checkpoints,
      currentDepth: 0,
      settings: {
        enabled: true,
        maxConcurrent: agentSettings.maxConcurrent,
        maxDepth: agentSettings.maxDepth,
        maxPerTask: agentSettings.maxPerTask,
        maxPerSession: agentSettings.maxPerSession,
        keepWorktrees: agentSettings.keepWorktrees,
      },
      onWarning: (msg) => settingsWarnings.push(msg),
      runnerFn: createLoopSubagentRunner({
        modelClient,
        modelInfoFor: (ref) => (ref ? resolveModelInfo(ref, catalog, registry) : undefined),
        baseRegistry: toolRegistry,
        parentSession: session,
        mainModel: () => agentSource.model?.() ?? runtime.model,
        getParentPolicy: parentPolicy,
      }),
      // After a writer's changes are merged, run the project checks in the real workspace,
      // but only where the parent's policy lets run_check run without asking anyone.
      postMergeCheck: async ({ subagentId, signal }) => {
        const tool = toolRegistry.get("run_check");
        if (!tool) return { ran: false, ok: false, summary: "run_check is not available" };
        const policy = parentPolicy();
        const kinds = runtime.settings.checks.verifyKinds;
        const outcomes: string[] = [];
        let ok = true;
        for (const kind of kinds) {
          const input = tool.contract.inputSchema.parse({ kind });
          const risk = tool.contract.riskOf?.(input, { workspaceRoot }) ?? tool.contract.risk;
          const decision = new PolicyEngine().evaluate({
            tool: "run_check",
            args: input,
            risk,
            mode: policy.mode,
            workspace: { root: workspaceRoot, trusted: policy.trusted },
            sandbox: policy.sandbox,
            allowYolo: policy.allowYolo,
            rules: policy.rules,
          });
          if (decision.effect !== "allow") {
            return {
              ran: false,
              ok: false,
              summary: `run_check (${kind}) needs approval in ${policy.mode} mode; run it yourself with run_check`,
            };
          }
          const res = await tool.execute(input, {
            session,
            signal,
            callId: `merge_${subagentId}_${kind}`,
            projectRoot: workspaceRoot,
          });
          const data = res.ok ? (res.data as { status?: string; rawTail?: string }) : undefined;
          if (!res.ok) {
            ok = false;
            outcomes.push(`${kind}: error: ${res.error}`);
          } else if (data?.status === "not_configured") {
            outcomes.push(`${kind}: not configured`);
          } else if (data?.status === "passed") {
            outcomes.push(`${kind}: passed`);
          } else {
            ok = false;
            outcomes.push(
              `${kind}: ${data?.status ?? "failed"}
${data?.rawTail ?? ""}`.trim(),
            );
          }
        }
        return { ran: true, ok, summary: outcomes.join("; ") };
      },
    });
    for (const tool of createOrchestratorTools(orchestrator)) toolRegistry.register(tool);
  }

  const promptFor = async (m: ApprovalMode, ref: string, useStartupBranch = false) =>
    buildSystemPrompt(
      await gatherSystemPromptInput(
        workspaceRoot,
        m,
        ref,
        toolRegistry.listVisible().map((t) => t.contract.name),
        useStartupBranch ? { hasGitBranch: true, gitBranch } : undefined,
      ),
    );
  // Ranked repo map for the prompt: built once per session, skipped for $HOME/root,
  // and aborted cleanly if it takes longer than 1s so it never starves Turn 1 or disk I/O.
  const repoMapIndex = new RepoMapIndex();
  const isHomeOrRoot =
    workspaceRoot === canonicalWorkspaceRoot(os.homedir()) ||
    path.dirname(workspaceRoot) === workspaceRoot;
  let repoMapBuild: Promise<string | undefined> | undefined;
  const repoMap = (): Promise<string | undefined> => {
    if (isHomeOrRoot) return Promise.resolve(undefined);
    if (!repoMapBuild) {
      const ac = new AbortController();
      let timeoutResolve: ((value: undefined) => void) | undefined;
      const timeoutPromise = new Promise<undefined>((resolve) => {
        timeoutResolve = resolve;
      });
      const timer = setTimeout(() => {
        ac.abort();
        perf?.setMeta("repoMapTimedOut", true);
        timeoutResolve?.(undefined);
      }, 1000);
      timer.unref();
      repoMapBuild = Promise.race([
        repoMapIndex
          .buildRepoMap(workspaceRoot, {
            maxTokens: 1500,
            maxFiles: 2500,
            codeOnly: true,
            signal: ac.signal,
          })
          .then((r) => {
            perf?.setCounter("repoMapFiles", r.files);
            perf?.setMeta("repoMapStale", r.stale);
            return !r.stale && r.files > 20 && r.map ? r.map : undefined;
          })
          .catch((err: unknown) => {
            if (!ac.signal.aborted) {
              settingsWarnings.push(
                `Repo map skipped: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
            return undefined;
          })
          .finally(() => clearTimeout(timer)),
        timeoutPromise,
      ]);
    }
    return repoMapBuild;
  };
  let promptMode = mode;
  let promptModel = model;

  const stopSysPrompt = perf?.startTimer("system_prompt");
  const initialSystemPrompt = await promptFor(mode, model, true);
  stopSysPrompt?.();

  const runtime: Runtime = {
    workspaceRoot,
    settings,
    settingsWarnings,
    trusted,
    trustDecided,
    async setTrusted(value) {
      if (value) {
        await trustStore.trust(workspaceRoot);
        // Project settings that were held back while untrusted now apply.
        const reloaded = await readSettings(true);
        runtime.settings = reloaded.settings;
        // Project MCP servers still need per-server approval; trust only lets them be considered.
        runtime.mcp?.setContext({
          settings: reloaded.settings,
          workspaceTrusted: true,
          scopeOf: (name) => mcpScopeFromOrigins(reloaded.origins, name),
        });
      } else {
        await trustStore.decline(workspaceRoot);
      }
      runtime.trusted = value;
      runtime.trustDecided = true;
    },
    model,
    modelInfo,
    modelInfoFor: (ref) => (ref ? resolveModelInfo(ref, catalog, registry) : undefined),
    mode,
    effort,
    theme,
    customThemes: userThemes.themes,
    gitBranch,
    rylowHome,
    modelClient,
    registry,
    catalog,
    toolRegistry,
    mcp: built?.mcp,
    waitForMcp: () => built?.mcpReady ?? Promise.resolve(),
    perf,
    sandbox,
    sandboxContext,
    session,
    checkpoints,
    sessionIndex,
    orchestrator,
    setAgentSource(source) {
      agentSource = source;
    },
    contextDeps() {
      const ctx = runtime.settings.context;
      const contextSettings: ContextBudgeterSettings = {
        ...(ctx.maxTokens ? { maxTokens: ctx.maxTokens } : {}),
        compactAt: ctx.compactAt,
      };
      const ref = runtime.settings.model.summarize;
      const info = ref ? runtime.modelInfoFor(ref) : undefined;
      return {
        contextSettings,
        ...(info
          ? {
              summarizer: createModelSummarizer(modelClient, info, {
                sessionId: session.sessionId,
              }),
            }
          : {}),
        ...(sessionIndex ? { sessionIndex } : {}),
        ...(ctx.repoMapInPrompt ? { repoMap } : {}),
      };
    },
    async compactNow({ model: ref, focus }) {
      const deps = runtime.contextDeps();
      const info = runtime.modelInfoFor(ref || runtime.model);
      if (!info)
        throw createRylowError({
          code: ErrorCode.MODEL_UNRESOLVED,
          class: "config",
          userMessage: NO_MODEL_MESSAGE,
        });
      const summarizer =
        deps.summarizer ??
        createModelSummarizer(modelClient, info, { sessionId: session.sessionId });
      const res = await compactSession({
        session,
        summarizer,
        workspaceRoot,
        recentTurns: 2,
        focus,
        emit: (data) => appendCompactedEvent(session, data),
      });
      if (!res)
        return "Nothing to compact yet: the history is not longer than the turns kept verbatim.";
      const note = res.fallbackUsed
        ? " The summary model gave unusable output twice, so a ledger-based summary was used."
        : "";
      return `Context compacted: ${res.beforeTokens.toLocaleString()} → ${res.afterTokens.toLocaleString()} tokens (${res.turns} turns summarized).${note}`;
    },
    systemPrompt: initialSystemPrompt,
    async refreshSystemPrompt(update = {}) {
      promptMode = update.mode ?? promptMode;
      promptModel = update.model ?? promptModel;
      runtime.systemPrompt = await promptFor(promptMode, promptModel);
      return runtime.systemPrompt;
    },
    async dispose() {
      await trashPrunePromise;
      // Stop subagents first: they use the session and tools closed below.
      if (orchestrator) {
        const live = orchestrator
          .listAgents()
          .filter((a) => ["pending", "ready", "running"].includes(String(a.status)))
          .map((a) => a.id);
        if (live.length > 0) await orchestrator.agentCancel({ ids: live, reason: "Session ended" });
      }
      // Only close what this runtime opened; injected sessions belong to the caller.
      await built?.dispose();
      session.setOnAppended(undefined);
      try {
        sessionIndex?.close();
      } catch {
        // already closed
      }
      if (!opts.session) await session.close();
    },
  };
  stopRuntimeTotal?.();
  return runtime;
}
