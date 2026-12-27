import * as fs from "node:fs";
import * as path from "node:path";
import process from "node:process";
import {
  defaultCredentialManager,
  defaultRegistry,
  freeKindOf,
  type LocalModel,
  listOpenRouterFreeModels,
  ModelCatalog,
  PAID_ORDER,
  PROVIDER_ENV_VARS,
  type ProviderAuthStatus,
  type ProviderRegistry,
  pickBestLocalModel,
  providerEnvVar,
  providerOffersFreeTier,
} from "@rylow/ai";
import type { SelectorItem } from "@rylow/tui";
import {
  deleteUserSetting,
  readUserSettings,
  rylowHomeDir,
  updateUserSettings,
} from "../runtime/settings-io.js";
import type { InteractiveApp } from "./app.js";
import { buildConnectItems } from "./commands/connect.js";
import { applyModelChange } from "./commands/shared.js";
import {
  connectProvider,
  envVarHint,
  shortName,
  showDataPolicyNote,
  validateKeyFormat,
  withProgress,
} from "./connect-core.js";
import { formatNotice } from "./errors.js";
import { bareId, hostedProviders } from "./model-picker.js";
import { wizardLogo } from "./welcome.js";

export { envVarHint, validateKeyFormat };

export interface OnboardingResult {
  completed: boolean;
  model?: string | undefined;
  effort?: string | undefined;
  provider?: string | undefined;
  apiKey?: string | undefined;
  skipped?: boolean | undefined;
}

export interface OnboardingOptions {
  registry?: ProviderRegistry | undefined;
  catalog?: ModelCatalog | undefined;
  /** fetch used to check API keys against the provider. */
  fetchFn?: typeof fetch | undefined;
  /** Local servers found in the background; defaults to the app's own detector. */
  detector?: import("@rylow/ai").LocalDetector | undefined;
}

export interface ShouldRunOnboardingOptions {
  isPlain?: boolean | undefined;
  hasExplicitModel?: boolean | undefined;
  homeDir?: string | undefined;
  /**
   * Whether the runtime resolved a model (flag, env, saved model, provider with a key, local
   * model). When given it alone decides: the wizard runs only when no model resolved.
   */
  modelResolved?: boolean | undefined;
  /** The person skipped the wizard before (settings onboarding.skipped). */
  skipped?: boolean | undefined;
}

/**
 * Checks whether first-run onboarding is needed: the runtime found no model to use and the
 * person has not skipped the wizard. Without `modelResolved` (older callers) the home directory
 * is inspected instead: settings, credentials and key environment variables.
 */
export function shouldRunOnboarding(
  isPlain = false,
  options?: ShouldRunOnboardingOptions,
): boolean {
  if (isPlain || options?.isPlain) return false;
  if (options?.hasExplicitModel) return false;
  if (process.env.RYLOW_SKIP_ONBOARDING === "1") return false;
  if (options?.skipped) return false;
  if (options?.modelResolved !== undefined) return !options.modelResolved;

  // Same directory the settings loader and credential store use (RYLOW_HOME aware).
  const rylowHome = options?.homeDir ? path.join(options.homeDir, ".rylow") : rylowHomeDir();

  // 1. Check if ~/.rylow/settings.json marks onboarding as completed
  try {
    const settingsPath = path.join(rylowHome, "settings.json");
    if (fs.existsSync(settingsPath)) {
      const data = JSON.parse(fs.readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
      if (
        (data.onboarding as Record<string, unknown> | undefined)?.completed === true ||
        (data.onboarding as Record<string, unknown> | undefined)?.skipped === true ||
        (data.model as Record<string, unknown> | undefined)?.main
      ) {
        return false;
      }
    }
  } catch {
    // ignore read error
  }

  // 2. Check if any recognized environment variable provides an API key
  const hasEnvKey = defaultRegistry
    .list()
    .filter((def) => def.authType !== "none")
    .some((def) =>
      (PROVIDER_ENV_VARS[def.id] ?? [def.apiKeyEnv ?? providerEnvVar(def.id)]).some((name) =>
        Boolean(process.env[name]),
      ),
    );
  if (hasEnvKey) return false;

  // 3. Check if ~/.rylow/credentials.json exists with stored keys
  try {
    const credPath = path.join(rylowHome, "credentials.json");
    if (fs.existsSync(credPath)) {
      const credData = JSON.parse(fs.readFileSync(credPath, "utf-8")) as Record<string, unknown>;
      // The credentials file stores keys under "entries" (see CredentialsFileStore).
      const creds = (credData.entries ?? credData.credentials) as
        | Record<string, unknown>
        | undefined;
      if (creds && Object.keys(creds).length > 0) {
        return false;
      }
    }
  } catch {
    // ignore read error
  }

  return true;
}

/** Wizard passes (back to the first screen) before it gives up and remembers a skip. */
const MAX_PASSES = 3;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

/** The free providers offered under "Use a free model", best first. */
const FREE_CHOICES = ["openrouter", "google", "groq"] as const;

/**
 * First-run flow, at most three screens, detected options first:
 *
 * 1. "Get started": what was found (running local models, keys already set) selectable with
 *    one Enter, then "Use a free model", "Use my API key", "Use a local model", "Skip for now".
 * 2. For a free model or an API key: which provider.
 * 3. The key (masked paste, tested, stored). The model is the provider's default, so there is
 *    no fourth screen; /model changes it.
 *
 * Esc on the first screen is remembered (no nagging every launch): the status line says
 * "no model" and /connect adds one. Nothing is saved before a working model is chosen.
 */
export async function runOnboardingWizard(
  app: InteractiveApp,
  credentialManager = defaultCredentialManager,
  options: OnboardingOptions = {},
): Promise<OnboardingResult> {
  const state = app.getState();
  const registry = options.registry ?? defaultRegistry;
  const catalog = options.catalog ?? new ModelCatalog({ registry, loadCache: true });
  const detector = options.detector ?? state.localDetector;
  const hosted = hostedProviders(registry);
  const note = (text: string, style = "text.subtle") =>
    state.committedLines.push([{ text, style }]);

  const skipRemembered = async (): Promise<OnboardingResult> => {
    // Ctrl+C is an exit, not a choice: nothing is remembered.
    if (app.exiting) return { completed: false, skipped: true };
    const saved = await updateUserSettings({ onboarding: { skipped: true } });
    if (!saved.ok) {
      state.committedLines.push(
        ...formatNotice(`Could not save settings to ${saved.path}: ${saved.error}`),
      );
    }
    note("No model yet. /connect adds one.", "status.segment.mode");
    return { completed: false, skipped: true };
  };

  // The big logo appears here and nowhere else.
  state.committedLines.push(...wizardLogo(app.renderContext()));

  /** Saves the choice and says honestly that Rylow is ready. */
  const finish = async (ref: string, via: string, provider: string): Promise<OnboardingResult> => {
    applyModelChange(state, ref);
    state.status.effort = undefined;
    const settings = await readUserSettings().catch(() => ({}) as Record<string, unknown>);
    const savedRecent = (settings.model as { recent?: unknown } | undefined)?.recent;
    const recent = [
      ref,
      ...(Array.isArray(savedRecent) ? savedRecent.filter((r) => r !== ref) : []),
    ].slice(0, 8);
    const saved = await updateUserSettings({
      model: { main: ref, recent },
      onboarding: { completed: true, completedAt: new Date().toISOString() },
    });
    if (saved.ok) {
      // The new model starts at its own default effort, not a previous model's level.
      await deleteUserSetting(["model", "effort"]);
      await deleteUserSetting(["onboarding", "skipped"]);
      note(`✓ Ready. Using ${bareId(ref)} (${via}). /model changes it.`, "status.segment.mode");
    } else {
      state.committedLines.push(
        ...formatNotice(`Could not save settings to ${saved.path}: ${saved.error}`),
      );
      note(`Using ${bareId(ref)} for this session only.`, "status.segment.ctx.warn");
    }
    const def = registry.get(provider);
    if (def && freeKindOf(ref, { registry, catalog }) !== undefined) {
      const ack = (settings.privacy as { acknowledged?: Record<string, unknown> } | undefined)
        ?.acknowledged;
      await showDataPolicyNote(state, def, ack);
    }
    return { completed: true, provider, model: ref };
  };

  /** A provider's default model; OpenRouter gets its biggest free tool-capable one. */
  const modelFor = async (providerId: string): Promise<string | undefined> => {
    if (providerId === "openrouter") {
      const key = (await credentialManager.resolve("openrouter"))?.value;
      const free = await withProgress(state, "Loading free models...", () =>
        listOpenRouterFreeModels({
          apiKey: key,
          fetchFn: options.fetchFn ?? state.fetchFn,
          force: true,
        }),
      );
      if (free.models[0]) return free.models[0].ref;
    }
    return catalog.defaultFor(providerId);
  };

  /** Key step for a provider, then the model. Undefined when the person backed out. */
  const connectAndFinish = async (providerId: string): Promise<OnboardingResult | undefined> => {
    const def = registry.get(providerId);
    if (!def) return undefined;
    const outcome = await connectProvider({
      state,
      def,
      credentialManager,
      fetchFn: options.fetchFn,
    });
    if (outcome.status === "cancelled") return undefined;
    if (outcome.status === "failed") {
      state.committedLines.push(...formatNotice(outcome.message));
      return undefined;
    }
    if ((outcome.source === "keychain" || outcome.source === "file") && outcome.fingerprint) {
      note(
        `✓ ${shortName(def)} key saved in ${outcome.source} (${outcome.fingerprint}).`,
        "status.segment.mode",
      );
    }
    const ref = await modelFor(providerId);
    if (!ref) {
      note(`${shortName(def)} connected, but it has no default model. Pick one with /model.`);
      await updateUserSettings({
        onboarding: { completed: true, completedAt: new Date().toISOString() },
      });
      return { completed: true, provider: providerId };
    }
    const via =
      outcome.source === "env"
        ? `${providerEnvVar(providerId)} from your environment`
        : shortName(def);
    return finish(ref, via, providerId);
  };

  for (let pass = 0; pass < MAX_PASSES; pass++) {
    // What is already there: running local models and keys that resolve now.
    if (detector) await Promise.race([detector.refresh(), sleep(600)]);
    const local = (detector?.servers() ?? []).flatMap((s) =>
      s.models.filter((m) => !m.embedding).map((m) => ({ m, server: s.name })),
    );
    let statuses: ProviderAuthStatus[] = [];
    try {
      statuses = await credentialManager.getStatus(hosted.map((p) => p.id));
    } catch {
      // No status: only the setup choices are shown.
    }
    const ready = new Map(
      statuses.filter((s) => s.hasCredential).map((s) => [s.providerId, s] as const),
    );

    const found: SelectorItem<string>[] = [];
    const bestLocal = pickBestLocalModel(local.map((l) => l.m));
    const localSorted = [...local].sort(
      (a, b) =>
        Number(b.m === bestLocal) - Number(a.m === bestLocal) ||
        Number(b.m.tools !== false) - Number(a.m.tools !== false) ||
        a.m.ref.localeCompare(b.m.ref),
    );
    for (const { m, server } of localSorted.slice(0, 3)) {
      found.push({
        id: `local:${m.ref}`,
        label: m.id,
        description: `${server} · local`,
        ...(m.tools === false ? { warn: "no tools" } : {}),
        group: "Found",
      });
    }
    const keyed = [...ready.keys()]
      .map((id) => ({ id, def: registry.get(id), ref: catalog.defaultFor(id) }))
      .filter((k): k is { id: string; def: NonNullable<typeof k.def>; ref: string } =>
        Boolean(k.def && k.ref),
      )
      .sort(
        (a, b) =>
          Number(providerOffersFreeTier(b.def, catalog)) -
            Number(providerOffersFreeTier(a.def, catalog)) ||
          PAID_ORDER.indexOf(a.id) - PAID_ORDER.indexOf(b.id),
      );
    for (const k of keyed.slice(0, 3)) {
      const status = ready.get(k.id);
      found.push({
        id: `key:${k.id}`,
        label: bareId(k.ref),
        description: `${shortName(k.def)} · ${status?.source === "env" ? "key in env" : "saved key"}${
          providerOffersFreeTier(k.def, catalog) ? " · free tier" : ""
        }`,
        group: "Found",
      });
    }

    const choices: SelectorItem<string>[] = [
      {
        id: "free",
        label: "Use a free model",
        description: "OpenRouter, Gemini or Groq",
        group: "Set up",
      },
      {
        id: "key",
        label: "Use my API key",
        description: "OpenAI, Anthropic and more",
        group: "Set up",
      },
      {
        id: "local",
        label: "Use a local model",
        description: "Ollama, LM Studio, llama.cpp",
        group: "Set up",
      },
      {
        id: "skip",
        label: "Skip for now",
        description: "/connect adds one later",
        group: "Set up",
      },
    ];
    const first = await app.openSelector("Get started", [...found, ...choices]);
    if (!first) return skipRemembered();

    if (first.id === "skip") return skipRemembered();

    if (first.id.startsWith("local:")) {
      const ref = first.id.slice("local:".length);
      const server = ref.split("/")[0] ?? "";
      return finish(ref, registry.get(server)?.name ?? "local", server);
    }
    if (first.id.startsWith("key:")) {
      const providerId = first.id.slice("key:".length);
      const ref = catalog.defaultFor(providerId);
      if (!ref) continue;
      const source = ready.get(providerId)?.source;
      const def = registry.get(providerId);
      return finish(
        ref,
        source === "env"
          ? `${providerEnvVar(providerId)} from your environment`
          : def
            ? shortName(def)
            : providerId,
        providerId,
      );
    }

    if (first.id === "free" || first.id === "key") {
      const items = buildConnectItems({
        registry,
        catalog,
        statuses: ready,
        local: [],
      }).filter((i) =>
        first.id === "free"
          ? (FREE_CHOICES as readonly string[]).includes(i.id)
          : i.group !== "Free",
      );
      const picked = await app.openSelector(
        first.id === "free" ? "Free models" : "Choose a provider",
        items,
        { fuzzy: true, maxVisible: 10 },
      );
      if (!picked) continue;
      const result = await connectAndFinish(picked.id);
      if (result) return result;
      continue;
    }

    // "Use a local model"
    if (detector) await Promise.race([detector.refresh(), sleep(600)]);
    const models: LocalModel[] = (detector?.servers() ?? []).flatMap((s) =>
      s.models.filter((m) => !m.embedding),
    );
    if (models.length === 0) {
      note(
        "No local model server found. Start Ollama (ollama serve) or LM Studio, then pick this again.",
      );
      continue;
    }
    const best = pickBestLocalModel(models);
    const items = models
      .sort((a, b) => Number(b === best) - Number(a === best) || a.ref.localeCompare(b.ref))
      .map(
        (m): SelectorItem<string> => ({
          id: m.ref,
          label: m.id,
          description: "local",
          ...(m.tools === false ? { warn: "no tools" } : {}),
        }),
      );
    const chosen = await app.openSelector("Local models", items, { fuzzy: true, maxVisible: 10 });
    if (!chosen) continue;
    const server = chosen.id.split("/")[0] ?? "";
    return finish(chosen.id, registry.get(server)?.name ?? "local", server);
  }
  return skipRemembered();
}
