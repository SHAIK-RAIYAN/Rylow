import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import { defaultCredentialManager, formatFingerprint, PROVIDER_ENV_VARS } from "@rylow/ai";
import type { SelectorItem } from "@rylow/tui";
import type { InteractiveApp } from "./app.js";

export interface OnboardingResult {
  completed: boolean;
  model?: string | undefined;
  effort?: string | undefined;
  provider?: string | undefined;
  apiKey?: string | undefined;
  skipped?: boolean | undefined;
}

export interface ShouldRunOnboardingOptions {
  isPlain?: boolean | undefined;
  hasExplicitModel?: boolean | undefined;
  homeDir?: string | undefined;
}

/**
 * Checks whether first-run onboarding is needed.
 * Returns true only on fresh installs without existing settings, credentials, or explicit model flags.
 */
export function shouldRunOnboarding(
  isPlain = false,
  options?: ShouldRunOnboardingOptions,
): boolean {
  if (isPlain || options?.isPlain) return false;
  if (options?.hasExplicitModel) return false;
  if (process.env.RYLOW_SKIP_ONBOARDING === "1") return false;

  const home = options?.homeDir ?? os.homedir();

  // 1. Check if ~/.rylow/settings.json marks onboarding as completed
  try {
    const settingsPath = path.join(home, ".rylow", "settings.json");
    if (fs.existsSync(settingsPath)) {
      const data = JSON.parse(fs.readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
      if (
        (data.onboarding as Record<string, unknown> | undefined)?.completed === true ||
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
    const credPath = path.join(home, ".rylow", "credentials.json");
    if (fs.existsSync(credPath)) {
      const credData = JSON.parse(fs.readFileSync(credPath, "utf-8")) as Record<string, unknown>;
      const creds = credData.credentials as Record<string, unknown> | undefined;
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

/**
 * Persists chosen model, effort, and onboarding completion status to ~/.rylow/settings.json.
 */
export function persistUserSettings(
  settings: { model: string; effort: string; completed?: boolean },
  homeDir?: string,
): void {
  const home = homeDir ?? os.homedir();
  const dir = path.join(home, ".rylow");
  const settingsPath = path.join(dir, "settings.json");

  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    let existing: Record<string, unknown> = {};
    if (fs.existsSync(settingsPath)) {
      try {
        existing = JSON.parse(fs.readFileSync(settingsPath, "utf-8")) as Record<string, unknown>;
      } catch {
        existing = {};
      }
    }

    const modelObj = (existing.model as Record<string, unknown> | undefined) ?? {};
    modelObj.main = settings.model;
    modelObj.effort = settings.effort;
    existing.model = modelObj;

    const onboardingObj = (existing.onboarding as Record<string, unknown> | undefined) ?? {};
    onboardingObj.completed = settings.completed ?? true;
    onboardingObj.completedAt = new Date().toISOString();
    existing.onboarding = onboardingObj;

    fs.writeFileSync(settingsPath, JSON.stringify(existing, null, 2), "utf-8");
  } catch {
    // Non-fatal if settings write fails
  }
}

/**
 * Runs the interactive first-run onboarding wizard.
 */
export async function runOnboardingWizard(
  app: InteractiveApp,
  credentialManager = defaultCredentialManager,
): Promise<OnboardingResult> {
  const state = app.getState();

  // Inspect existing provider credentials
  const hasGemini = Boolean(await credentialManager.resolve("google"));
  const hasClaude = Boolean(await credentialManager.resolve("anthropic"));
  const hasOpenAI = Boolean(await credentialManager.resolve("openai"));
  const hasDeepSeek = Boolean(await credentialManager.resolve("deepseek"));
  const hasXAI = Boolean(await credentialManager.resolve("xai"));
  const hasMistral = Boolean(await credentialManager.resolve("mistral"));

  // 1. Provider selection
  const providers: SelectorItem<string>[] = [
    {
      id: "google",
      label: "Google Gemini",
      badge: hasGemini ? "ready · free tier" : "free tier available",
      description: "Fast, generous free tier at aistudio.google.com, 1M context",
    },
    {
      id: "anthropic",
      label: "Anthropic Claude",
      badge: hasClaude ? "ready · top coder" : "top coding agent",
      description: "Claude 3.7 Sonnet / 3.5 Haiku, premier coding models",
    },
    {
      id: "openai",
      label: "OpenAI GPT",
      badge: hasOpenAI ? "ready" : "multimodal",
      description: "GPT-4o, GPT-4o-mini, flagship reasoning",
    },
    {
      id: "deepseek",
      label: "DeepSeek",
      badge: hasDeepSeek ? "ready" : "cost efficient",
      description: "DeepSeek V3 coder & DeepSeek R1 reasoning",
    },
    {
      id: "xai",
      label: "xAI Grok",
      badge: hasXAI ? "ready" : "needs key",
      description: "Grok-2 flagship coding",
    },
    {
      id: "mistral",
      label: "Mistral",
      badge: hasMistral ? "ready" : "needs key",
      description: "Codestral & Mistral Large",
    },
    {
      id: "ollama",
      label: "Ollama (local)",
      badge: "ready (local)",
      description: "Run local open weights models completely offline (no key required)",
    },
    {
      id: "skip",
      label: "I'll configure this later",
      description: "Launch directly with defaults",
    },
  ];

  const chosenProvider = await app.openSelector("Setup Step 1/4: Choose AI Provider", providers);

  if (!chosenProvider || chosenProvider.id === "skip") {
    state.committedLines.push([
      { text: "Setup skipped. ", style: "status.segment.mode" },
      { text: "Run /setup or /model anytime to configure.", style: "text.subtle" },
    ]);
    return { completed: false, skipped: true };
  }

  const provId = chosenProvider.id;

  // 2. Model selection for chosen provider
  const modelOptions: Record<string, SelectorItem<string>[]> = {
    google: [
      {
        id: "google/gemini-2.5-flash",
        label: "gemini-2.5-flash",
        badge: "free tier · fast",
        description: "Recommended: 1M context, free tier available",
      },
      {
        id: "google/gemini-2.5-pro",
        label: "gemini-2.5-pro",
        badge: "complex code",
        description: "Deep reasoning & complex architectures",
      },
    ],
    anthropic: [
      {
        id: "anthropic/claude-3-7-sonnet",
        label: "claude-3-7-sonnet",
        badge: "recommended",
        description: "Top coding agent performance",
      },
      {
        id: "anthropic/claude-3-5-haiku",
        label: "claude-3-5-haiku",
        badge: "ultra fast",
        description: "Fast & lightweight",
      },
    ],
    openai: [
      {
        id: "openai/gpt-4o",
        label: "gpt-4o",
        badge: "multimodal",
        description: "Flagship multimodal reasoning",
      },
      {
        id: "openai/gpt-4o-mini",
        label: "gpt-4o-mini",
        badge: "efficient",
        description: "Fast and lightweight",
      },
    ],
    deepseek: [
      {
        id: "deepseek/deepseek-chat",
        label: "deepseek-chat",
        badge: "V3",
        description: "DeepSeek V3 coder",
      },
      {
        id: "deepseek/deepseek-reasoner",
        label: "deepseek-reasoner",
        badge: "R1",
        description: "DeepSeek R1 reasoning",
      },
    ],
    xai: [
      {
        id: "xai/grok-2",
        label: "grok-2",
        badge: "flagship",
        description: "xAI Grok-2 coding model",
      },
    ],
    mistral: [
      {
        id: "mistral/codestral-latest",
        label: "codestral-latest",
        badge: "code specialist",
        description: "Mistral Codestral model",
      },
    ],
    ollama: [
      {
        id: "ollama/qwen2.5-coder:7b",
        label: "qwen2.5-coder:7b",
        badge: "recommended local",
        description: "Local coding model (requires Ollama running locally)",
      },
      {
        id: "ollama/llama3.2",
        label: "llama3.2",
        badge: "general",
        description: "Local lightweight model",
      },
    ],
  };

  const models = modelOptions[provId] ?? modelOptions.google ?? [];
  const chosenModel = await app.openSelector("Setup Step 2/4: Choose Model", models);
  if (!chosenModel) {
    return { completed: false, skipped: true };
  }
  const modelId = chosenModel.id;

  // 3. Effort selection
  const effortLevels: SelectorItem<string>[] = [
    {
      id: "medium",
      label: "medium",
      badge: "recommended",
      description: "Balanced quality and latency",
    },
    { id: "low", label: "low", description: "Quick answers, brief deliberation" },
    { id: "high", label: "high", description: "Deep reasoning for complex codebases" },
    { id: "minimal", label: "minimal", description: "Fastest response time without thinking" },
  ];
  const chosenEffort = await app.openSelector("Setup Step 3/4: Reasoning Effort", effortLevels);
  if (!chosenEffort) {
    return { completed: false, skipped: true };
  }
  const effort = chosenEffort.id;

  // 4. Authentication / API Key Setup
  let authStatus = "Not configured";

  if (provId === "ollama") {
    authStatus = "Local execution (no key needed)";
    state.committedLines.push([
      { text: "ℹ Ollama: ", style: "prompt.symbol" },
      {
        text: "Runs locally at http://127.0.0.1:11434. No API key required.",
        style: "text.subtle",
      },
    ]);
  } else {
    // Check if key already exists
    const existingCred = await credentialManager.resolve(provId);
    const envVars = PROVIDER_ENV_VARS[provId] ?? [];
    const envVarName = envVars[0] ?? `${provId.toUpperCase()}_API_KEY`;

    const authChoices: SelectorItem<string>[] = [];

    if (existingCred) {
      authChoices.push({
        id: "keep",
        label: `Use existing credential (${existingCred.source})`,
        badge: "ready",
        description: `Masked key: ${existingCred.fingerprint || formatFingerprint(existingCred.value)}`,
      });
    }

    authChoices.push({
      id: "enter",
      label: "Enter API key now",
      badge: "securely stored",
      description: "Stored in OS Keychain or encrypted credentials file",
    });

    authChoices.push({
      id: "env",
      label: `I'll set ${envVarName} in environment / .env`,
      description: "Configure key manually via environment variables",
    });

    authChoices.push({
      id: "skip_auth",
      label: "Skip authentication for now",
      description: "Proceed to terminal without configuring key",
    });

    const chosenAuth = await app.openSelector(
      `Setup Step 4/4: Configure ${chosenProvider.label} Authentication`,
      authChoices,
    );

    if (chosenAuth?.id === "keep") {
      authStatus = `Ready (${existingCred?.source ?? "env"})`;
    } else if (chosenAuth?.id === "enter") {
      let keyEntered = false;

      while (!keyEntered) {
        const rawKey = await app.openTextInput(`Enter API Key for ${chosenProvider.label}`, {
          masked: true,
          placeholder: "Paste or type API key...",
        });

        if (!rawKey) {
          authStatus = "Skipped key entry";
          break;
        }

        const trimmed = rawKey.trim();
        const validation = validateKeyFormat(provId, trimmed);

        if (!validation.valid) {
          state.committedLines.push([
            { text: "⚠ Format warning: ", style: "status.segment.ctx.warn" },
            { text: validation.hint || "Suspicious key format.", style: "text.subtle" },
          ]);

          const retryChoices: SelectorItem<string>[] = [
            { id: "reenter", label: "Re-enter API key", description: "Try entering the key again" },
            {
              id: "save_anyway",
              label: "Save anyway",
              description: "Use this key despite the warning",
            },
            { id: "cancel", label: "Cancel key entry", description: "Skip authentication for now" },
          ];

          const retryChoice = await app.openSelector("Key Format Validation", retryChoices);
          if (retryChoice?.id === "save_anyway") {
            try {
              const res = await credentialManager.store(provId, trimmed);
              process.env[envVarName] = trimmed;
              authStatus = `Stored in ${res.source} (${res.fingerprint})`;
              keyEntered = true;
            } catch (err) {
              state.committedLines.push([
                { text: `Error saving key: ${(err as Error).message}`, style: "error" },
              ]);
            }
          } else if (retryChoice?.id === "cancel") {
            authStatus = "Skipped key entry";
            break;
          }
          // If "reenter", loop continues
        } else {
          try {
            const res = await credentialManager.store(provId, trimmed);
            process.env[envVarName] = trimmed;
            authStatus = `Stored in ${res.source} (${res.fingerprint})`;
            keyEntered = true;
          } catch (err) {
            state.committedLines.push([
              { text: `Error saving key: ${(err as Error).message}`, style: "error" },
            ]);
            break;
          }
        }
      }
    } else if (chosenAuth?.id === "env") {
      authStatus = `Awaiting ${envVarName} in environment`;
      state.committedLines.push([
        { text: "Tip: ", style: "prompt.symbol" },
        {
          text: `Set ${envVarName}=<your_key> in your .env or shell environment.`,
          style: "text.subtle",
        },
      ]);
    } else {
      authStatus = "Skipped";
    }
  }

  // Apply chosen settings to interactive state
  state.model = modelId;
  state.status.model = modelId;
  state.status.effort = effort;

  // Persist to user settings (~/.rylow/settings.json)
  persistUserSettings({
    model: modelId,
    effort,
    completed: true,
  });

  // Final confirmation card
  state.committedLines.push([
    {
      text: "╭─ [Rylow Configuration Summary] ──────────────────────────────────────────╮",
      style: "border",
    },
  ]);
  state.committedLines.push([
    { text: "│ ", style: "border" },
    { text: "Provider:   ", style: "prompt.symbol" },
    { text: chosenProvider.label.padEnd(61), style: "text" },
    { text: " │", style: "border" },
  ]);
  state.committedLines.push([
    { text: "│ ", style: "border" },
    { text: "Model:      ", style: "prompt.symbol" },
    { text: modelId.padEnd(61), style: "text" },
    { text: " │", style: "border" },
  ]);
  state.committedLines.push([
    { text: "│ ", style: "border" },
    { text: "Effort:     ", style: "prompt.symbol" },
    { text: effort.padEnd(61), style: "text" },
    { text: " │", style: "border" },
  ]);
  state.committedLines.push([
    { text: "│ ", style: "border" },
    { text: "Auth:       ", style: "prompt.symbol" },
    { text: authStatus.slice(0, 61).padEnd(61), style: "text" },
    { text: " │", style: "border" },
  ]);
  state.committedLines.push([
    {
      text: "╰──────────────────────────────────────────────────────────────────────────╯",
      style: "border",
    },
  ]);

  state.committedLines.push([
    { text: "✓ Configuration saved! Ready for your prompts.", style: "status.segment.mode" },
  ]);

  return {
    completed: true,
    provider: provId,
    model: modelId,
    effort,
  };
}
