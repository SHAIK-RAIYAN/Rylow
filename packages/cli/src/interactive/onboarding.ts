import process from "node:process";
import type { SelectorItem } from "@rylow/tui";
import type { InteractiveApp } from "./app.js";

export interface OnboardingResult {
  completed: boolean;
  model?: string | undefined;
  effort?: string | undefined;
  provider?: string | undefined;
  apiKey?: string | undefined;
}

/**
 * Checks whether first-run onboarding is needed.
 * Returns true if no API key is set in environment and user is running an interactive terminal.
 */
export function shouldRunOnboarding(isPlain = false): boolean {
  if (isPlain) return false;
  if (process.env.RYLOW_SKIP_ONBOARDING === "1") return false;

  const hasAnyKey = Boolean(
    process.env.GEMINI_API_KEY ||
      process.env.OPENAI_API_KEY ||
      process.env.ANTHROPIC_API_KEY ||
      process.env.DEEPSEEK_API_KEY ||
      process.env.XAI_API_KEY ||
      process.env.MISTRAL_API_KEY,
  );

  return !hasAnyKey;
}

/**
 * Runs the interactive first-run onboarding wizard.
 */
export async function runOnboardingWizard(app: InteractiveApp): Promise<OnboardingResult> {
  const state = app.getState();

  // 1. Provider selection
  const providers: SelectorItem<string>[] = [
    {
      id: "google",
      label: "Google Gemini",
      badge: "free tier available",
      description: "Fast, generous free tier at aistudio.google.com, 1M context",
    },
    {
      id: "anthropic",
      label: "Anthropic Claude",
      badge: "top coding agent",
      description: "Claude 3.7 Sonnet / 3.5 Haiku, premier coding models",
    },
    {
      id: "openai",
      label: "OpenAI GPT",
      badge: "multimodal",
      description: "GPT-4o, GPT-4o-mini, reasoning models",
    },
    {
      id: "deepseek",
      label: "DeepSeek",
      badge: "cost efficient",
      description: "DeepSeek V3 coder & DeepSeek R1 reasoning",
    },
    {
      id: "ollama",
      label: "Ollama (local)",
      badge: "no key required",
      description: "Run local open weights models completely offline",
    },
    {
      id: "skip",
      label: "I'll configure this later",
      description: "Launch directly with defaults",
    },
  ];

  const chosenProvider = await app.openSelector("Setup Step 1/3: Choose AI Provider", providers);

  if (!chosenProvider || chosenProvider.id === "skip") {
    return { completed: false };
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
        description: "Flagship reasoning",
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
    ollama: [
      {
        id: "ollama/qwen2.5-coder:7b",
        label: "qwen2.5-coder:7b",
        badge: "coding",
        description: "Local coding model",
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
  const chosenModel = await app.openSelector("Setup Step 2/3: Choose Model", models);
  const modelId = chosenModel?.id ?? models[0]?.id ?? "google/gemini-2.5-flash";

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
  ];
  const chosenEffort = await app.openSelector("Setup Step 3/3: Reasoning Effort", effortLevels);
  const effort = chosenEffort?.id ?? "medium";

  // Apply chosen settings
  state.model = modelId;
  state.status.model = modelId;
  state.status.effort = effort;

  state.committedLines.push([
    { text: "✓ Setup completed! ", style: "status.segment.mode" },
    { text: `Configured model: ${modelId} · effort: ${effort}`, style: "text" },
  ]);

  if (provId === "google" && !process.env.GEMINI_API_KEY) {
    state.committedLines.push([
      { text: "Tip: ", style: "prompt.symbol" },
      { text: "Get a free Gemini API key at ", style: "text.subtle" },
      { text: "https://aistudio.google.com/apikey", style: "accent" },
      { text: " and set GEMINI_API_KEY in your .env", style: "text.subtle" },
    ]);
  }

  return {
    completed: true,
    provider: provId,
    model: modelId,
    effort,
  };
}
