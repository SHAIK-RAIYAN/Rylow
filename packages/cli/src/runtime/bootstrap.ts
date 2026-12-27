import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import {
  applyProviderSettings,
  chooseStartupModel,
  createAutoModelClient,
  DEFAULT_OLLAMA_NUM_CTX,
  defaultRegistry,
  LocalDetector,
  ModelCatalog,
  type ModelClient,
  type ModelInfo,
  onCredentialResolved,
  type ProviderRegistry,
  providerOfRef,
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
  pruneSessions,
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
  configureAudit,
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

/** The same situation seen from inside the app, where "rylow" is already running. */
export const NO_MODEL_TUI_MESSAGE =
  "No model selected. Type /connect to add one, or /model <provider/model>.";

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
  /** Asks the person a question for the ask_user tool (interactive only). */
  askUser?: import("@rylow/tools").AskUserHandler | undefined;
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
  /** Local model servers found in the background (Ollama, LM Studio, llama.cpp, vLLM, Jan). */
  localDetector: LocalDetector;
  /** Set when startup picked the model itself (not a flag, env or saved choice): one line to show. */
  startupNote?: string | undefined;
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
    resolveModel: (ref: string) => ModelInfo | undefined;
    contextSettings: ContextBudgeterSettings;
    summarizer?: SummarizerFn;
    sessionIndex?: SqliteSessionIndex;
    repoMap?: () => Promise<string | undefined>;
    /** Model fallback chain (settings routing.fallback) and how to resolve its refs. */
    fallbackModels?: string[];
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
  /**
   * Compacts the history now (/compact). `signal` aborts the summarizer request
   * (Ctrl+C); the history is then left unchanged and the call rejects.
   */
  compactNow(opts: {
    model?: string | undefined;
    focus?: string | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<string>;
  /** The real system prompt (OS, shell, AGENTS.md, skills, memory, mode rules). */
  systemPrompt: string;
  /**
   * Rebuilds systemPrompt, e.g. after /mode or /model changes, /init writes
   * AGENTS.md, or /memory adds a fact. Returns the new prompt.
   */
  refreshSystemPrompt(update?: { mode?: ApprovalMode; model?: string }): Promise<string>;
  /**
   * Makes `next` the live session after /new or /resume: recall indexing, compaction,
   * tools, subagents and dispose() all follow it, helpers still running for the old one
   * are stopped, and the old store is closed (unless the caller injected it).
   */
  replaceSession(next: SessionStore): Promise<void>;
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
 * Sets a local model's window and tool flag to what the server reported, so the context
 * percentage and the tool list match the real model. Ollama's window is also capped by the
 * num_ctx Rylow sends. Unknown models keep the conservative defaults.
 */
function applyLocalModelFacts(
  info: ModelInfo,
  registry: ProviderRegistry,
  detector: LocalDetector,
): void {
  const local = detector.find(info.id);
  const def = registry.get(info.provider);
  if (!local || !def || def.authType !== "none") return;
  if (local.contextWindow) {
    info.contextWindow =
      def.id === "ollama"
        ? Math.min(local.contextWindow, def.numCtx ?? DEFAULT_OLLAMA_NUM_CTX)
        : local.contextWindow;
  }
  if (local.tools === false) info.caps = { ...info.caps, tools: false, parallelTools: false };
}

/** How long startup waits for local servers when it has no saved model to use. */
const STARTUP_LOCAL_WAIT_MS = 700;

export interface StartupResolution {
  model: string;
  /** One line when the choice was not the person's own ("Using ollama/x (a local model is running)"). */
  note?: string | undefined;
}

/**
 * Resolves the main model ref. Precedence:
 * flag -> RYLOW_MODEL -> the saved model when it can still run -> a running local model with
 * tools -> a provider with a key (free tier first, then a fixed order) -> "".
 * Local servers are only waited for (briefly) when there is no saved model to use.
 */
export async function resolveStartup(input: {
  flags: RuntimeFlags;
  env: NodeJS.ProcessEnv;
  settings: Settings;
  origins: Map<string, SettingsOrigin>;
  registry: ProviderRegistry;
  catalog: ModelCatalog;
  detector: LocalDetector;
  perf?: PerfTrace | undefined;
}): Promise<StartupResolution> {
  const { flags, env, settings, origins, registry, catalog, detector, perf } = input;
  if (flags.model) return { model: flags.model };
  if (env.RYLOW_MODEL) return { model: env.RYLOW_MODEL };

  const lastUsed =
    isExplicit(origins, "model.main") && settings.model.main ? settings.model.main : undefined;
  // Credentials are checked concurrently; `ready` still follows registry order.
  const candidates = registry
    .list()
    .filter((def) => def.authType !== "none" && def.id !== "gemini");
  const resolvedKeys = await Promise.all(
    candidates.map((def) => registry.resolveApiKeyAsync(def.id, flags.apiKey)),
  );
  const ready = candidates.filter((_, i) => resolvedKeys[i]).map((def) => def.id);
  const lastProvider = lastUsed ? providerOfRef(lastUsed, registry) : undefined;
  const lastUsable =
    lastProvider !== undefined &&
    (registry.get(lastProvider)?.authType === "none" || ready.includes(lastProvider));

  // Servers are probed in the background; only a missing saved model makes startup wait.
  if (lastUsable) {
    detector.start();
  } else {
    const stopLocal = perf?.startTimer("local_detection");
    await Promise.race([
      detector.refresh(),
      new Promise((resolve) => setTimeout(resolve, STARTUP_LOCAL_WAIT_MS).unref()),
    ]);
    stopLocal?.();
  }
  const choice = chooseStartupModel({
    lastUsed,
    readyProviders: ready,
    localServers: detector.servers(),
    registry,
    catalog,
  });
  if (!choice) return { model: "" };
  if (choice.reason === "last-used") return { model: choice.ref };
  const why =
    choice.reason === "local"
      ? "a local model is running"
      : lastUsed
        ? `no key for ${lastProvider ?? "the saved provider"}`
        : choice.reason === "free-key"
          ? "free tier key found"
          : "key found";
  const also = choice.alsoReady.length > 0 ? ` Also ready: ${choice.alsoReady.join(", ")}.` : "";
  return { model: choice.ref, note: `Using ${choice.ref} (${why}).${also} /model to change.` };
}

/** The model ref only; see resolveStartup for the note. */
export async function resolveModel(input: {
  flags: RuntimeFlags;
  env: NodeJS.ProcessEnv;
  settings: Settings;
  origins: Map<string, SettingsOrigin>;
  registry: ProviderRegistry;
  catalog: ModelCatalog;
  fetchFn: typeof fetch;
  detector?: LocalDetector | undefined;
  perf?: PerfTrace | undefined;
}): Promise<string> {
  const detector = input.detector ?? new LocalDetector({ fetchFn: input.fetchFn });
  return (await resolveStartup({ ...input, detector })).model;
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
  // Everything this call opens, so a failure part-way closes it instead of leaking
  // the session lock, the SQLite handle and MCP/LSP child processes.
  const opened: OpenedResources = {};
  try {
    return await createRuntimeInner(opts, opened);
  } catch (err) {
    try {
      opened.index?.close();
    } catch {
      // already closed
    }
    await opened.built?.dispose().catch(() => undefined);
    if (opened.session) {
      opened.session.setOnAppended(undefined);
      await opened.session.close().catch(() => undefined);
    }
    throw err;
  }
}

interface OpenedResources {
  session?: SessionStore | undefined;
  index?: SqliteSessionIndex | undefined;
  built?: { dispose: () => Promise<void> } | undefined;
}

async function createRuntimeInner(
  opts: CreateRuntimeOptions,
  opened: OpenedResources,
): Promise<Runtime> {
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

  // A mode on the command line is checked first (a typo is a usage error), then fed to the
  // loader's flags layer so an administrator's managed settings still override it.
  if (flags.mode !== undefined) validateMode(flags.mode);
  const readSettings = (asTrusted: boolean) =>
    loadSettings({
      workspaceRoot,
      homeDir: rylowHome,
      env,
      managedPath: opts.managedSettingsPath,
      trusted: asTrusted,
      flags: { mode: flags.mode, effort: flags.effort },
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
    isExplicit(origins, "permissions.mode") ? settings.permissions.mode : "ask",
  );
  if (mode === "yolo" && !settings.permissions.allowYolo) {
    const message =
      "Mode 'yolo' is disabled. Set permissions.allowYolo=true in ~/.rylow/settings.json to enable it.";
    if (origins.get("permissions.mode")?.scope === "flags") {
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

  const localDetector = new LocalDetector({ fetchFn: opts.fetchFn ?? globalThis.fetch, env });
  const stopModelResolve = perf?.startTimer("model_resolve");
  const startup = await resolveStartup({
    flags,
    env,
    settings,
    origins,
    registry,
    catalog,
    detector: localDetector,
    perf,
  });
  stopModelResolve?.();
  const model = startup.model;
  if (startup.note) settingsWarnings.push(startup.note);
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
  if (modelInfo) applyLocalModelFacts(modelInfo, registry, localDetector);
  stopModelInfo?.();

  // Flag and RYLOW_EFFORT beat a saved model.effort; a saved top-level effort is the weakest.
  const effortScope = origins.get("effort")?.scope;
  const effort =
    effortScope === "flags" || effortScope === "env"
      ? settings.effort
      : (settings.model.effort ?? (isExplicit(origins, "effort") ? settings.effort : undefined));
  const theme = flags.theme ?? settings.ui.theme;

  const modelClient =
    opts.modelClient ??
    createAutoModelClient({
      registry,
      catalog,
      ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
      anthropicCacheTtl: settings.cache.anthropicTtl,
      connectTimeoutMs: settings.network.connectTimeoutMs,
      firstChunkTimeoutMs: settings.network.firstChunkTimeoutMs,
      idleTimeoutMs: settings.network.idleTimeoutMs,
      requestTimeoutMs: settings.network.requestTimeoutMs,
    });

  configureAudit({ enabled: settings.audit.enabled, dir: path.join(rylowHome, "audit") });

  const projectId = computeProjectId(workspaceRoot);

  // Run independent startup operations in parallel: theme loading, sandbox probe,
  // session store opening/creation, and git branch detection.
  const [userThemes, sandbox, openedSession, gitBranch] = await Promise.all([
    perf?.measure("themes", () => loadUserThemes(rylowHome)) ??
      Promise.resolve(loadUserThemes(rylowHome)),
    perf?.measure("sandbox_probe", () =>
      resolveSandbox({
        setting: settings.sandbox.enabled,
        network: settings.sandbox.network,
        allowedHosts: settings.sandbox.allowedHosts,
        provider: settings.sandbox.provider,
        image: settings.sandbox.image,
      }),
    ) ??
      resolveSandbox({
        setting: settings.sandbox.enabled,
        network: settings.sandbox.network,
        allowedHosts: settings.sandbox.allowedHosts,
        provider: settings.sandbox.provider,
        image: settings.sandbox.image,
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
  let session = openedSession;
  // A session the caller injected stays theirs to close.
  if (openedSession !== opts.session) opened.session = openedSession;
  const checkpoints =
    opts.checkpoints ??
    new CheckpointManager({
      workspaceRoot,
      projectId,
      maxSizeMB: settings.checkpoints.maxSizeMB,
      maxFileMB: settings.checkpoints.maxFileMB,
      retentionDays: settings.checkpoints.retentionDays,
    });
  // Old sessions (and checkpoint history) are pruned in the background; never the current one.
  // dispose() waits for it, so no git process outlives the runtime.
  const sessionPrunePromise = pruneSessions({
    baseDir: opts.sessionsBaseDir,
    retentionDays: settings.sessions.retentionDays,
    maxTotalMb: settings.sessions.maxTotalMb,
    keepSessionIds: [session.sessionId],
    checkpointManager: checkpoints,
  })
    .catch((err) =>
      settingsWarnings.push(
        `Could not prune old sessions: ${err instanceof Error ? err.message : String(err)}`,
      ),
    )
    .then(() => undefined);

  // Tools and subagents hold this stand-in, so they follow the session when /new or
  // /resume swaps it (see replaceSession); everything else reads the `session` variable.
  const sessionProxy = new Proxy({} as SessionStore, {
    get(_target, prop) {
      const value = Reflect.get(session, prop, session) as unknown;
      return typeof value === "function" ? value.bind(session) : value;
    },
    set(_target, prop, value) {
      return Reflect.set(session, prop, value, session);
    },
  });

  // Recall index: one persistent DB shared by sessions, kept live by the session store.
  const stopSqlite = perf?.startTimer("sqlite_index");
  let sessionIndex: SqliteSessionIndex | undefined;
  let indexerWarn: ((msg: string) => void) | undefined;
  try {
    if (SqliteSessionIndex.isAvailable()) {
      await fsp.mkdir(rylowHome, { recursive: true });
      sessionIndex = new SqliteSessionIndex(path.join(rylowHome, "index.db"));
      opened.index = sessionIndex;
      new SessionIndexer(sessionIndex, session, (msg) => settingsWarnings.push(msg)).attach();
      indexerWarn = (msg) => settingsWarnings.push(msg);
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
        session: sessionProxy,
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
        askUser: opts.askUser,
        onWarning: (msg) => settingsWarnings.push(msg),
      });
  stopToolReg?.();
  opened.built = built;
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
      sessionStore: sessionProxy,
      checkpointManager: checkpoints,
      currentDepth: 0,
      settings: {
        enabled: true,
        maxConcurrent: agentSettings.maxConcurrent,
        maxDepth: agentSettings.maxDepth,
        maxPerTask: agentSettings.maxPerTask,
        maxPerSession: agentSettings.maxPerSession,
        keepWorktrees: agentSettings.keepWorktrees,
        rerunOnConflict: agentSettings.rerunOnConflict,
      },
      onWarning: (msg) => settingsWarnings.push(msg),
      runnerFn: createLoopSubagentRunner({
        modelClient,
        modelInfoFor: (ref) => (ref ? resolveModelInfo(ref, catalog, registry) : undefined),
        baseRegistry: toolRegistry,
        parentSession: sessionProxy,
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
    // Subagent spend comes out of the same budget as the main run.
    const costCap = settings.budget.maxCostUsd;
    const tokenCap = settings.budget.maxTokens;
    orchestrator.setRemainingBudget({
      ...(costCap !== null ? { costUsd: costCap * settings.budget.subagentShare } : {}),
      ...(typeof tokenCap === "number"
        ? { tokens: Math.floor(tokenCap * settings.budget.subagentShare) }
        : {}),
    });
  }

  // Trust can change mid-session (setTrusted); every prompt rebuild reads the current value.
  let trustedNow = trusted;
  const promptFor = async (m: ApprovalMode, ref: string, useStartupBranch = false) =>
    buildSystemPrompt(
      await gatherSystemPromptInput(
        workspaceRoot,
        m,
        ref,
        toolRegistry.listVisible().map((t) => t.contract.name),
        {
          ...(useStartupBranch ? { hasGitBranch: true, gitBranch } : {}),
          // Repository instructions and memory facts load only for a trusted folder.
          trusted: trustedNow,
          contextWindow: resolveModelInfo(ref, catalog, registry)?.contextWindow ?? undefined,
        },
      ),
    );
  // Ranked repo map for the prompt: built once per session, skipped for $HOME/root,
  // and aborted cleanly if it takes longer than 1s so it never starves Turn 1 or disk I/O.
  const repoMapIndex = new RepoMapIndex();
  const isHomeOrRoot =
    workspaceRoot === canonicalWorkspaceRoot(os.homedir()) ||
    path.dirname(workspaceRoot) === workspaceRoot;
  let repoMapBuild: Promise<string | undefined> | undefined;
  const repoMap = async (hints?: {
    workingSet: string[];
    query: string;
    maxTokens: number;
  }): Promise<string | undefined> => {
    if (isHomeOrRoot) return undefined;
    if (repoMapBuild) {
      // Indexed already: re-rank for this turn from the cache (no disk walk).
      const first = await repoMapBuild;
      if (!first || !hints) return first;
      const r = repoMapIndex.rankFromCache({
        maxTokens: hints.maxTokens,
        workingSet: hints.workingSet,
        query: hints.query,
      });
      return r.map || first;
    }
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
            maxTokens: hints?.maxTokens ?? 1500,
            workingSet: hints?.workingSet,
            query: hints?.query,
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
      trustedNow = value;
      runtime.trusted = value;
      runtime.trustDecided = true;
    },
    model,
    modelInfo,
    modelInfoFor: (ref) => {
      const info = ref ? resolveModelInfo(ref, catalog, registry) : undefined;
      if (info) applyLocalModelFacts(info, registry, localDetector);
      return info;
    },
    localDetector,
    startupNote: startup.note,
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
        // Fallback models resolve to the same model facts the main model uses.
        resolveModel: (ref: string) => resolveModelInfo(ref, catalog, registry),
        ...(info
          ? {
              summarizer: createModelSummarizer(modelClient, info, {
                sessionId: session.sessionId,
              }),
            }
          : {}),
        ...(sessionIndex ? { sessionIndex } : {}),
        ...(ctx.repoMapInPrompt ? { repoMap } : {}),
        ...(runtime.settings.routing.fallback.length > 0
          ? {
              fallbackModels: runtime.settings.routing.fallback,
              resolveModel: (r: string) => resolveModelInfo(r, catalog, registry),
            }
          : {}),
      };
    },
    async compactNow({ model: ref, focus, signal }) {
      if (signal?.aborted)
        throw createRylowError({
          code: ErrorCode.CANCELLED,
          class: "internal",
          userMessage: "Cancelled.",
        });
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
        createModelSummarizer(modelClient, info, { sessionId: session.sessionId, signal });
      const compaction = compactSession({
        session,
        summarizer,
        workspaceRoot,
        recentTurns: 2,
        focus,
        signal,
        emit: (data) => appendCompactedEvent(session, data),
      });
      const res = await (signal
        ? Promise.race([
            compaction,
            new Promise<never>((_, reject) => {
              signal.addEventListener(
                "abort",
                () =>
                  reject(
                    createRylowError({
                      code: ErrorCode.CANCELLED,
                      class: "internal",
                      userMessage: "Cancelled.",
                    }),
                  ),
                { once: true },
              );
            }),
          ])
        : compaction);
      if (!res)
        return "Nothing to compact yet: the history is not longer than the turns kept verbatim.";
      const note = res.fallbackUsed
        ? " The summary model gave unusable output twice, so a ledger-based summary was used."
        : "";
      return `Context compacted: ${res.beforeTokens.toLocaleString("en-US")} → ${res.afterTokens.toLocaleString("en-US")} tokens (${res.turns} turns summarized).${note}`;
    },
    systemPrompt: initialSystemPrompt,
    async refreshSystemPrompt(update = {}) {
      promptMode = update.mode ?? promptMode;
      promptModel = update.model ?? promptModel;
      runtime.systemPrompt = await promptFor(promptMode, promptModel);
      return runtime.systemPrompt;
    },
    async replaceSession(next) {
      const previous = session;
      if (next === previous) return;
      // Helpers of the old chat write into its folder: stop them before it is closed.
      if (orchestrator) {
        const live = orchestrator
          .listAgents()
          .filter((a) => ["pending", "ready", "running"].includes(String(a.status)))
          .map((a) => a.id);
        if (live.length > 0) await orchestrator.agentCancel({ ids: live, reason: "Chat changed" });
      }
      previous.setOnAppended(undefined);
      session = next;
      runtime.session = next;
      if (sessionIndex) {
        try {
          new SessionIndexer(sessionIndex, next, indexerWarn).attach();
        } catch (err) {
          settingsWarnings.push(
            `Recall index could not follow the new chat: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      // A session the caller injected stays theirs to close.
      if (previous !== opts.session) await previous.close();
    },
    async dispose() {
      await trashPrunePromise;
      await sessionPrunePromise;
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
      if (session !== opts.session) await session.close();
    },
  };
  stopRuntimeTotal?.();
  return runtime;
}
