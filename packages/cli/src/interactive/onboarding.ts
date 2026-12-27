import * as fs from "node:fs";
import * as path from "node:path";
import process from "node:process";
import {
  defaultCredentialManager,
  defaultRegistry,
  ModelCatalog,
  PROVIDER_ENV_VARS,
  type ProviderRegistry,
  verifyApiKey,
} from "@rylow/ai";
import type { SelectorItem } from "@rylow/tui";
import { deleteUserSetting, rylowHomeDir, updateUserSettings } from "../runtime/settings-io.js";
import type { InteractiveApp } from "./app.js";
import {
  bareId,
  describeModel,
  hostedProviders,
  localOllamaItems,
  providerPickerItems,
} from "./model-picker.js";
import { wizardLogo } from "./welcome.js";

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
  /** fetch used to probe local Ollama and to check API keys against the provider. */
  fetchFn?: typeof fetch | undefined;
}

export interface ShouldRunOnboardingOptions {
  isPlain?: boolean | undefined;
  hasExplicitModel?: boolean | undefined;
  homeDir?: string | undefined;
  /**
   * Whether the runtime resolved a model (flag, env, saved model, provider with a key, local
   * Ollama). When given it alone decides: the wizard runs only when no model resolved.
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
  const hasEnvKey = Boolean(
    process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      process.env.OPENAI_API_KEY ||
      process.env.ANTHROPIC_API_KEY ||
      process.env.DEEPSEEK_API_KEY ||
      process.env.XAI_API_KEY ||
      process.env.MISTRAL_API_KEY ||
      process.env.DASHSCOPE_API_KEY ||
      process.env.MOONSHOT_API_KEY ||
      process.env.OPENROUTER_API_KEY,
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

/**
 * Validates API key formatting for known provider patterns.
 */
export function validateKeyFormat(
  providerId: string,
  key: string,
): { valid: boolean; hint?: string } {
  const trimmed = key.trim();
  if (trimmed.length < 10) {
    return { valid: false, hint: "API key is too short (must be at least 10 characters)." };
  }

  switch (providerId.toLowerCase()) {
    case "anthropic":
      if (!trimmed.startsWith("sk-ant-")) {
        return { valid: false, hint: "Anthropic keys typically start with 'sk-ant-'." };
      }
      break;
    case "openai":
      if (!trimmed.startsWith("sk-")) {
        return { valid: false, hint: "OpenAI keys typically start with 'sk-'." };
      }
      break;
    case "deepseek":
      if (!trimmed.startsWith("sk-")) {
        return { valid: false, hint: "DeepSeek keys typically start with 'sk-'." };
      }
      break;
    case "xai":
      if (!trimmed.startsWith("xai-")) {
        return { valid: false, hint: "xAI keys typically start with 'xai-'." };
      }
      break;
    case "google":
      if (!trimmed.startsWith("AIza") && trimmed.length < 20) {
        return { valid: false, hint: "Google Gemini keys typically start with 'AIza'." };
      }
      break;
  }

  return { valid: true };
}

/** How to set an environment variable for the current shell: PowerShell syntax on Windows. */
export function envVarHint(name: string, platform: string = process.platform): string {
  return platform === "win32" ? `$env:${name} = "your-key"` : `export ${name}=your-key`;
}

/**
 * Runs the first-run wizard: at most three screens (provider, API key when one is
 * needed, model). Effort, theme and approval mode keep their defaults and can be
 * changed later. Nothing is stored until the model is chosen; "I'll set this up
 * later" is remembered so the wizard does not return on every launch. The last line
 * says honestly whether Rylow is ready, and what is missing when it is not.
 */
export async function runOnboardingWizard(
  app: InteractiveApp,
  credentialManager = defaultCredentialManager,
  options: OnboardingOptions = {},
): Promise<OnboardingResult> {
  const state = app.getState();
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  // Providers, models and effort levels all come from the model catalog.
  const registry = options.registry ?? defaultRegistry;
  const catalog = options.catalog ?? new ModelCatalog({ registry, loadCache: true });
  const hosted = hostedProviders(registry);
  const statuses = await credentialManager.getStatus(hosted.map((p) => p.id));
  const ready = new Set(statuses.filter((s) => s.hasCredential).map((s) => s.providerId));
  const note = (text: string, style = "text.subtle") =>
    state.committedLines.push([{ text, style }]);
  const cancelled = (): OnboardingResult => ({ completed: false, skipped: true });
  const skipRemembered = async (): Promise<OnboardingResult> => {
    const saved = await updateUserSettings({ onboarding: { skipped: true } });
    if (!saved.ok)
      note(`⚠ Could not save settings to ${saved.path}: ${saved.error}`, "status.segment.ctx.warn");
    note("Setup skipped. Type /setup anytime to choose a model.", "status.segment.mode");
    return { completed: false, skipped: true };
  };

  // The big logo appears here and nowhere else.
  state.committedLines.push(...wizardLogo(app.renderContext()));

  // 1. Provider: local servers (no key) and cloud providers
  const ollamaDef = registry.get("ollama");
  const hasFreeTier = (id: string) => {
    const ref = catalog.defaultFor(id);
    return Boolean(ref && catalog.getModel(ref)?.freeTier?.available);
  };
  const cloudItems = providerPickerItems(catalog, registry, (id) => ready.has(id))
    .map(
      (item): SelectorItem<string> => ({
        ...item,
        group: "Cloud",
        badge: ready.has(item.id)
          ? `● key found${hasFreeTier(item.id) ? " · free tier" : ""}`
          : hasFreeTier(item.id)
            ? "free tier"
            : undefined,
      }),
    )
    .sort((a, b) => Number(hasFreeTier(b.id)) - Number(hasFreeTier(a.id)));

  let provId = "";
  let chosenLabel = "";
  let ollamaModels: SelectorItem<string>[] = [];
  while (!provId) {
    ollamaModels = ollamaDef ? await localOllamaItems(registry, fetchFn) : [];
    const ollamaUp = ollamaModels.length > 0;
    const providers: SelectorItem<string>[] = [];
    if (ollamaDef) {
      providers.push({
        id: "ollama",
        label: "Ollama",
        group: "Local (no key)",
        badge: ollamaUp ? "● running" : "not running",
        description: ollamaUp
          ? `${ollamaModels.length} model${ollamaModels.length === 1 ? "" : "s"} installed`
          : "Ollama not running — install from ollama.com or choose another provider",
      });
    }
    providers.push(...cloudItems, {
      id: "skip",
      label: "I'll set this up later",
      description: "Start without a model; /setup opens this again",
    });
    const chosen = await app.openSelector("Setup: Choose AI Provider", providers);
    if (!chosen) return cancelled();
    if (chosen.id === "skip") return skipRemembered();
    if (chosen.id === "ollama" && !ollamaUp) {
      note(
        "Ollama is not running. Install it from ollama.com and start it, or choose another provider.",
      );
      continue;
    }
    provId = chosen.id;
    chosenLabel = chosen.label;
  }

  // 2. API key (cloud), skipped when one is already available. The key is checked
  // against the provider now, but only kept in memory until the model is chosen.
  let pendingKey: string | undefined;
  let keyReady = provId === "ollama";
  if (provId !== "ollama") {
    const def = registry.get(provId);
    const existingCred = await credentialManager.resolve(provId);
    const envVarName = (PROVIDER_ENV_VARS[provId] ?? [])[0] ?? `${provId.toUpperCase()}_API_KEY`;
    if (existingCred) {
      keyReady = true;
      note(`✓ Using the ${chosenLabel} key from ${existingCred.source}.`, "status.segment.mode");
    } else {
      let problem = "";
      for (;;) {
        const rawKey = await app.openTextInput(
          `API key for ${chosenLabel}${problem ? ` (${problem})` : ""}`,
          { masked: true, placeholder: "Paste your API key (Esc to add it later)" },
        );
        if (!rawKey) {
          note(
            `No key entered. Add it later with /login ${provId}, or set ${envVarName}: ${envVarHint(envVarName)}`,
          );
          break;
        }
        const key = rawKey.trim();
        const format = validateKeyFormat(provId, key);
        const check = def ? await verifyApiKey(def, key, fetchFn) : undefined;
        if (check && !check.ok && check.rejected) {
          problem = check.message;
          note(`⚠ ${check.message}`, "status.segment.ctx.warn");
          continue;
        }
        if (check && !check.ok && !format.valid) {
          // Could not reach the provider and the key does not look right: ask again.
          problem = format.hint ?? "suspicious key";
          note(
            `⚠ ${check.message}; ${format.hint ?? "the key looks wrong"}`,
            "status.segment.ctx.warn",
          );
          continue;
        }
        if (check && !check.ok)
          note(`⚠ ${check.message}. Keeping it anyway.`, "status.segment.ctx.warn");
        pendingKey = key;
        break;
      }
    }
  }

  // 3. Model: from the catalog (or the installed Ollama models); the recommended one first
  let models: SelectorItem<string>[];
  if (provId === "ollama") {
    models = ollamaModels;
  } else {
    const recommended = catalog.defaultFor(provId);
    models = catalog.pickerModels(provId).flatMap((m) =>
      m.ref
        ? [
            {
              id: m.ref,
              label: bareId(m.ref),
              badge: m.ref === recommended ? "recommended" : undefined,
              description: describeModel(m),
            },
          ]
        : [],
    );
    models.sort((a, b) => Number(b.badge === "recommended") - Number(a.badge === "recommended"));
  }
  if (models.length === 0) {
    note(`No models are listed for ${chosenLabel}. Run /model once a provider is configured.`);
    return cancelled();
  }
  const chosenModel = await app.openSelector("Setup: Choose Model", models);
  if (!chosenModel) return cancelled();
  const modelId = chosenModel.id;

  // Done: store the key (if one was typed), save the choice, and say what is true.
  if (pendingKey) {
    try {
      const res = await credentialManager.store(provId, pendingKey);
      keyReady = true;
      note(`✓ Key saved to ${res.source} (${res.fingerprint}).`, "status.segment.mode");
    } catch (err) {
      note(
        `⚠ Could not save the key: ${(err as Error).message}. Run /login ${provId} to try again.`,
        "status.segment.ctx.warn",
      );
    }
  }
  state.model = modelId;
  state.status.model = modelId;
  state.status.effort = undefined;
  const saved = await updateUserSettings({
    model: { main: modelId },
    onboarding: { completed: true, completedAt: new Date().toISOString() },
  });
  if (saved.ok) {
    // The new model starts at its own default effort, not the previous model's level.
    await deleteUserSetting(["model", "effort"]);
    await deleteUserSetting(["onboarding", "skipped"]);
  } else {
    note(`⚠ Could not save settings to ${saved.path}: ${saved.error}`, "status.segment.ctx.warn");
  }
  if (!saved.ok) {
    note(`Using ${modelId} for this session only.`, "status.segment.ctx.warn");
  } else if (!keyReady) {
    note(
      `Model saved, but no API key yet: run /login ${provId} before asking.`,
      "status.segment.ctx.warn",
    );
  } else {
    note("✓ Ready. Ask anything.", "status.segment.mode");
  }

  return { completed: true, provider: provId, model: modelId };
}
