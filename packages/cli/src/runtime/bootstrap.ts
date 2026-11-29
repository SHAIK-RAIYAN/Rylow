import * as path from "node:path";
import process from "node:process";
import {
  CredentialManager,
  createAutoModelClient,
  ModelCatalog,
  type ModelClient,
  PROVIDER_ENV_VARS,
  ProviderRegistry,
} from "@rylow/ai";
import {
  buildSystemPrompt,
  CheckpointManager,
  computeProjectId,
  gatherSystemPromptInput,
  loadSettings,
  SessionStore,
  type ToolRegistry,
  WorkspaceTrustStore,
} from "@rylow/core";
import {
  type ApprovalMode,
  type ModelInfo,
  normalizeModelInfo,
  type Settings,
} from "@rylow/protocol";
import { canonicalWorkspaceRoot } from "@rylow/sandbox";
import { createDefaultToolRegistry } from "../interactive/tools.js";

export const VALID_APPROVAL_MODES: readonly ApprovalMode[] = [
  "plan",
  "ask",
  "auto-edit",
  "auto",
  "yolo",
];

const PROVIDER_DISCOVERY_ORDER = [
  "openai",
  "anthropic",
  "google",
  "deepseek",
  "xai",
  "mistral",
  "qwen",
  "moonshot",
  "openrouter",
  "groq",
  "together",
  "fireworks",
  "cerebras",
  "zai",
];

export interface RuntimeFlags {
  model?: string | undefined;
  mode?: string | undefined;
  theme?: string | undefined;
  effort?: string | undefined;
  apiKey?: string | undefined;
}

export interface CreateRuntimeOptions {
  cwd: string;
  flags?: RuntimeFlags | undefined;
  resumeSessionId?: string | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  modelClient?: ModelClient | undefined;
  toolRegistry?: ToolRegistry | undefined;
  session?: SessionStore | undefined;
  checkpoints?: CheckpointManager | undefined;
  catalog?: ModelCatalog | undefined;
  registry?: ProviderRegistry | undefined;
  ollamaBaseUrl?: string | undefined;
  isTrusted?: boolean | undefined;
}

export interface Runtime {
  workspaceRoot: string;
  settings: Settings;
  settingsWarnings: string[];
  model: string;
  modelInfo: ModelInfo;
  mode: ApprovalMode;
  effort?: string | undefined;
  theme: string;
  modelClient: ModelClient;
  registry: ProviderRegistry;
  catalog: ModelCatalog;
  toolRegistry: ToolRegistry;
  session: SessionStore;
  checkpoints: CheckpointManager;
  systemPrompt: string;
  isTrusted: boolean;
  trustStore: WorkspaceTrustStore;
  refreshSystemPrompt: (overrides?: {
    mode?: ApprovalMode | undefined;
    model?: string | undefined;
  }) => Promise<string>;
  dispose(): Promise<void>;
}

/**
 * Applies custom providers from settings to the registry.
 * Detailed provider mapping is wired in Phase 06.
 */
export function applyProviderSettings(_registry: ProviderRegistry, _settings: Settings): void {
  // Phase 06 implements custom provider overrides from settings.providers
}

export function synthesizeFallbackModelInfo(
  modelRef: string,
  registry: ProviderRegistry,
): ModelInfo {
  const slashIdx = modelRef.indexOf("/");
  const provider = slashIdx !== -1 ? modelRef.slice(0, slashIdx).toLowerCase() : "unconfigured";
  const resolvedProvider = provider === "gemini" ? "google" : provider;
  const def = registry.get(resolvedProvider);

  return normalizeModelInfo({
    ref: modelRef || "unconfigured/none",
    family: def?.family ?? "openai-chat",
    contextWindow: 32768,
    maxOutput: 8192,
    caps: {
      reasoning: null,
    },
    source: "user",
  });
}

async function probeOllamaFirstModel(baseUrl: string): Promise<string | null> {
  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/api/tags`;
    const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
    if (!res.ok) return null;
    const data = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
    const first = data.models?.[0]?.name ?? data.models?.[0]?.model;
    return first ? `ollama/${first}` : null;
  } catch {
    return null;
  }
}

async function resolveDefaultModelFromCredentials(
  registry: ProviderRegistry,
  catalog: ModelCatalog,
  env: NodeJS.ProcessEnv,
  apiKeyFlag?: string,
  ollamaBaseUrl = "http://127.0.0.1:11434",
): Promise<string | null> {
  for (const providerId of PROVIDER_DISCOVERY_ORDER) {
    // 1. Check caller-provided env (supports isolated test env dicts cleanly)
    const envVars = PROVIDER_ENV_VARS[providerId] ?? [];
    const hasCustomEnvKey = envVars.some((k) => Boolean(env[k]?.trim()));
    let hasCred = hasCustomEnvKey;

    if (!hasCred) {
      const def = registry.get(providerId);
      if (def?.apiKeyEnv && env[def.apiKeyEnv]?.trim()) {
        hasCred = true;
      }
    }

    if (!hasCred) {
      const resolved = await registry.resolveApiKeyAsync(providerId, apiKeyFlag);
      if (resolved) {
        hasCred = true;
      }
    }

    if (hasCred) {
      return catalog.defaultFor(providerId) ?? `${providerId}/default`;
    }
  }

  return probeOllamaFirstModel(ollamaBaseUrl);
}

/**
 * Shared runtime bootstrap for both interactive and headless modes.
 */
export async function createRuntime(opts: CreateRuntimeOptions): Promise<Runtime> {
  const flags = opts.flags ?? {};
  const env = opts.env ?? process.env;
  const workspaceRoot = canonicalWorkspaceRoot(opts.cwd);

  if (flags.mode !== undefined && !VALID_APPROVAL_MODES.includes(flags.mode as ApprovalMode)) {
    throw new Error(
      `Invalid approval mode '${flags.mode}'. Valid modes: ${VALID_APPROVAL_MODES.join(", ")}.`,
    );
  }

  const rylowHome = env.RYLOW_HOME?.trim() ? path.resolve(env.RYLOW_HOME) : undefined;
  const trustStore = new WorkspaceTrustStore({
    trustFilePath: rylowHome ? path.join(rylowHome, "trust.json") : undefined,
  });
  await trustStore.load();
  const isTrusted = opts.isTrusted ?? trustStore.isTrusted(workspaceRoot);

  const resolvedSettings = await loadSettings({
    workspaceRoot,
    homeDir: rylowHome,
    trusted: isTrusted,
    env,
    flags: {
      model: flags.model,
      mode: flags.mode,
      theme: flags.theme,
      effort: flags.effort,
    },
  });
  const { settings, origins, warnings: settingsWarnings } = resolvedSettings;

  // Validate merged/explicit mode
  const explicitModeOrigin = origins.get("permissions.mode");
  const candidateMode =
    flags.mode ??
    (explicitModeOrigin && explicitModeOrigin.scope !== "defaults"
      ? settings.permissions.mode
      : "ask");

  if (!VALID_APPROVAL_MODES.includes(candidateMode as ApprovalMode)) {
    throw new Error(
      `Invalid approval mode '${candidateMode}'. Valid modes: ${VALID_APPROVAL_MODES.join(", ")}.`,
    );
  }
  const mode = candidateMode as ApprovalMode;

  const credentialManager = rylowHome
    ? new CredentialManager({
        rylowHome,
        credentialsPath: path.join(rylowHome, "credentials.json"),
      })
    : undefined;
  const registry =
    opts.registry ?? new ProviderRegistry(credentialManager ? { credentialManager } : undefined);
  applyProviderSettings(registry, settings);
  const catalog = opts.catalog ?? new ModelCatalog({ registry });

  // Resolve model: flags -> env -> explicit settings.model.main -> credential discovery -> Ollama -> null
  const modelOrigin = origins.get("model.main");
  const explicitSettingsModel =
    modelOrigin && modelOrigin.scope !== "defaults" ? settings.model.main : undefined;

  let resolvedModel: string | null =
    flags.model?.trim() || env.RYLOW_MODEL?.trim() || explicitSettingsModel?.trim() || null;

  if (!resolvedModel) {
    resolvedModel = await resolveDefaultModelFromCredentials(
      registry,
      catalog,
      env,
      flags.apiKey,
      opts.ollamaBaseUrl,
    );
  }

  const model = resolvedModel ?? "";
  const modelEffortOrigin = origins.get("model.effort");
  const topEffortOrigin = origins.get("effort");
  const effort =
    flags.effort?.trim() ||
    (modelEffortOrigin && modelEffortOrigin.scope !== "defaults"
      ? settings.model.effort
      : undefined) ||
    (topEffortOrigin && topEffortOrigin.scope !== "defaults" ? settings.effort : undefined);

  const themeOrigin = origins.get("ui.theme");
  const theme =
    flags.theme?.trim() ||
    (themeOrigin && themeOrigin.scope !== "defaults" ? settings.ui.theme : "dark");

  const modelInfo = model
    ? (catalog.getModel(model) ?? synthesizeFallbackModelInfo(model, registry))
    : synthesizeFallbackModelInfo("unconfigured/none", registry);

  const modelClient = opts.modelClient ?? createAutoModelClient({ registry, catalog });
  const toolRegistry = opts.toolRegistry ?? createDefaultToolRegistry({ settings, workspaceRoot });

  const projectId = computeProjectId(workspaceRoot);
  const baseDir = rylowHome ? path.join(rylowHome, "sessions") : undefined;

  const session =
    opts.session ??
    (opts.resumeSessionId
      ? await SessionStore.open({
          projectId,
          sessionId: opts.resumeSessionId,
          baseDir,
        })
      : await SessionStore.create({
          projectRoot: workspaceRoot,
          projectId,
          model: model || "unconfigured",
          mode,
          baseDir,
        }));

  const checkpoints =
    opts.checkpoints ??
    new CheckpointManager({
      workspaceRoot,
      projectId,
    });

  let currentMode = mode;
  let currentModel = model;
  const buildCurrentPrompt = async (): Promise<string> => {
    const toolNames = toolRegistry.toToolSpecs().map((spec) => spec.name);
    const promptInput = await gatherSystemPromptInput(
      workspaceRoot,
      currentMode,
      currentModel,
      toolNames,
    );
    return buildSystemPrompt(promptInput);
  };

  let systemPrompt = await buildCurrentPrompt();
  const refreshSystemPrompt = async (overrides?: {
    mode?: ApprovalMode | undefined;
    model?: string | undefined;
  }): Promise<string> => {
    if (overrides?.mode) currentMode = overrides.mode;
    if (overrides?.model !== undefined) currentModel = overrides.model;
    systemPrompt = await buildCurrentPrompt();
    return systemPrompt;
  };

  return {
    workspaceRoot,
    settings,
    settingsWarnings,
    model,
    modelInfo,
    mode,
    effort,
    theme,
    modelClient,
    registry,
    catalog,
    toolRegistry,
    session,
    checkpoints,
    isTrusted,
    trustStore,
    get systemPrompt() {
      return systemPrompt;
    },
    refreshSystemPrompt,
    async dispose(): Promise<void> {
      // MCP/LSP lifecycle hooks added in Phase 09
    },
  };
}
