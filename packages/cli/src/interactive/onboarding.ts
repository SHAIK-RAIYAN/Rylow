import * as fs from "node:fs";
import * as path from "node:path";
import process from "node:process";
import {
  defaultCredentialManager,
  defaultRegistry,
  formatFingerprint,
  getModelEffortInfo,
  ModelCatalog,
  PROVIDER_ENV_VARS,
  type ProviderRegistry,
  verifyApiKey,
} from "@rylow/ai";
import { type Line, lineWidth, type SelectorItem, stringWidth, truncateLine } from "@rylow/tui";
import { deleteUserSetting, rylowHomeDir, updateUserSettings } from "../runtime/settings-io.js";
import type { InteractiveApp } from "./app.js";
import {
  bareId,
  describeModel,
  effortPickerItems,
  hostedProviders,
  localOllamaItems,
  providerPickerItems,
} from "./model-picker.js";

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

/** Built-in themes offered by the wizard (custom ones from ~/.rylow/themes follow). */
const THEME_CHOICES: Array<[string, string]> = [
  ["dark", "Default modern dark palette"],
  ["light", "Clean daylight theme"],
  ["tokyo-night", "Vibrant dark with cyan/purple accents"],
  ["nord", "Arctic, cool blue palette"],
  ["solarized-dark", "Precision color dark palette"],
  ["solarized-light", "Warm solarized light palette"],
  ["high-contrast", "Maximum contrast for accessibility"],
  ["mono", "Monochrome, zero colors"],
  ["auto", "Follows the terminal background"],
];

/** Settings box for the final step: exactly `cols - 1` wide (never touches the right edge). */
export function summaryBoxLines(rows: Array<[string, string]>, cols: number): Line[] {
  const total = Math.max(30, cols - 1);
  const inner = total - 4;
  const title = "Rylow Configuration";
  const top: Line = [
    {
      text: `╭─ ${title} ${"─".repeat(Math.max(0, total - 5 - stringWidth(title)))}╮`,
      style: "border",
    },
  ];
  const body = rows.map(([label, value]): Line => {
    const labelText = `${label}:`.padEnd(12);
    const room = Math.max(1, inner - labelText.length);
    const shown = truncateLine([{ text: value, style: "text" }], room);
    const pad = " ".repeat(Math.max(0, room - lineWidth(shown)));
    return [
      { text: "│ ", style: "border" },
      { text: labelText, style: "prompt.symbol" },
      ...shown,
      { text: `${pad} │`, style: "border" },
    ];
  });
  const bottom: Line = [{ text: `╰${"─".repeat(total - 2)}╯`, style: "border" }];
  return [top, ...body, bottom];
}

/**
 * Runs the interactive first-run wizard: safety notice, provider, API key (checked
 * against the provider), model, effort, theme, then a summary. Nothing is saved until
 * "Start"; "Skip" is remembered so the wizard does not return on every launch.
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
    note("Setup skipped. Run /setup or /model anytime to configure.", "status.segment.mode");
    return { completed: false, skipped: true };
  };
  const previousTheme = state.theme ?? "dark";
  const restoreTheme = () => {
    state.setTheme?.(previousTheme);
  };

  // 0. Safety notice
  note("Rylow can read, edit, and run commands in this folder.", "warning");
  note("You approve risky actions.");
  note("Use `plan` mode to explore safely.");
  const ack = await app.openSelector("Welcome to Rylow: press Enter to continue", [
    { id: "ack", label: "I understand, continue", description: "Set up a provider and model" },
    { id: "skip", label: "Skip setup", description: "Configure later with /setup or /model" },
  ]);
  if (!ack) return cancelled();
  if (ack.id === "skip") return skipRemembered();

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
      label: "I'll configure this later",
      description: "Launch without a model",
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

  // 2. API key (cloud): checked against the provider; a rejected key is asked for again
  let authStatus = "Local execution (no key needed)";
  if (provId !== "ollama") {
    const def = registry.get(provId);
    const existingCred = await credentialManager.resolve(provId);
    const envVarName = (PROVIDER_ENV_VARS[provId] ?? [])[0] ?? `${provId.toUpperCase()}_API_KEY`;
    const authChoices: SelectorItem<string>[] = [];
    if (existingCred) {
      authChoices.push({
        id: "keep",
        label: `Use existing credential (${existingCred.source})`,
        badge: "● key found",
        description: `Masked key: ${existingCred.fingerprint || formatFingerprint(existingCred.value)}`,
      });
    }
    authChoices.push(
      {
        id: "enter",
        label: existingCred ? "Enter a different API key" : "Enter API key now",
        badge: "securely stored",
        description: "Stored in the OS keychain or the credentials file",
      },
      {
        id: "env",
        label: `I'll set ${envVarName} in my environment`,
        description: "Configure the key yourself",
      },
      {
        id: "skip_auth",
        label: "Skip authentication for now",
        description: "Continue without a key",
      },
    );
    const chosenAuth = await app.openSelector(`Setup: ${chosenLabel} API key`, authChoices);
    if (!chosenAuth) return cancelled();

    if (chosenAuth.id === "keep") {
      authStatus = `Ready (${existingCred?.source ?? "env"})`;
    } else if (chosenAuth.id === "enter") {
      authStatus = "Skipped key entry";
      let problem = "";
      for (;;) {
        const rawKey = await app.openTextInput(
          `API key for ${chosenLabel}${problem ? ` (${problem})` : ""}`,
          { masked: true, placeholder: "Paste or type API key (Esc to skip)" },
        );
        if (!rawKey) break;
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
          note(`⚠ ${check.message}. Saving it anyway.`, "status.segment.ctx.warn");
        try {
          const res = await credentialManager.store(provId, key);
          authStatus = `Stored in ${res.source} (${res.fingerprint})`;
          break;
        } catch (err) {
          problem = `could not save: ${(err as Error).message}`;
          note(`Error saving key: ${(err as Error).message}`, "error");
        }
      }
    } else if (chosenAuth.id === "env") {
      authStatus = `Awaiting ${envVarName} in environment`;
      note(`Tip: set ${envVarName}=<your_key> in your shell or .env.`);
    } else {
      authStatus = "Skipped";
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

  // 4. Effort: only for models that support it
  let effort: string | undefined;
  if (getModelEffortInfo(catalog.getModel(modelId)).supported) {
    const chosenEffort = await app.openSelector(
      "Setup: Reasoning Effort",
      effortPickerItems(catalog.getModel(modelId)),
    );
    if (!chosenEffort) return cancelled();
    effort = chosenEffort.id === "default" ? undefined : chosenEffort.id;
  }

  // 5. Theme, previewed live while moving through the list
  const themeItems: SelectorItem<string>[] = [
    ...THEME_CHOICES.map(([id, description]) => ({
      id,
      label: id,
      badge: id === previousTheme ? "current" : undefined,
      description,
    })),
    ...(state.customThemeNames ?? []).map((name) => ({
      id: name,
      label: name,
      badge: name === previousTheme ? "current" : undefined,
      description: "Custom theme from ~/.rylow/themes",
    })),
  ];
  const chosenTheme = await app.openSelector("Setup: Choose Theme", themeItems, {
    onHighlight: (item) => {
      state.setTheme?.(item.id);
    },
  });
  if (!chosenTheme) {
    restoreTheme();
    return cancelled();
  }
  const theme = chosenTheme.id;
  state.setTheme?.(theme);

  // 6. Summary, then Start (nothing is saved before this)
  const width = state.columns?.() ?? 80;
  const summary: Array<[string, string]> = [
    ["Provider", chosenLabel],
    ["Model", modelId],
    ["Effort", effort ?? "provider default"],
    ["Theme", theme],
    ["Auth", authStatus],
  ];
  state.committedLines.push(...summaryBoxLines(summary, width));
  const go = await app.openSelector("Setup: Ready", [
    { id: "start", label: "Start", description: "Save these settings and begin" },
    { id: "cancel", label: "Cancel", description: "Discard these choices" },
  ]);
  if (go?.id !== "start") {
    restoreTheme();
    return cancelled();
  }

  state.model = modelId;
  state.status.model = modelId;
  state.status.effort = effort;
  state.theme = theme;
  const saved = await updateUserSettings({
    model: { main: modelId, ...(effort ? { effort } : {}) },
    ui: { theme },
    onboarding: { completed: true, completedAt: new Date().toISOString() },
  });
  if (saved.ok) {
    // A model without effort levels must not keep the previous model's saved level.
    if (!effort) await deleteUserSetting(["model", "effort"]);
    await deleteUserSetting(["onboarding", "skipped"]);
  } else {
    note(`⚠ Could not save settings to ${saved.path}: ${saved.error}`, "status.segment.ctx.warn");
  }
  note("✓ Configuration saved! Ready for your prompts.", "status.segment.mode");

  return { completed: true, provider: provId, model: modelId, effort };
}
