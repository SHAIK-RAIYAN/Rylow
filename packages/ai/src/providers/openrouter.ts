import type { ProviderDef } from "./ollama.js";

export const openrouterProvider: ProviderDef = {
  id: "openrouter",
  name: "OpenRouter",
  family: "openai-chat",
  baseUrl: "https://openrouter.ai/api/v1",
  authType: "bearer",
  apiKeyEnv: "OPENROUTER_API_KEY",
  quirks: {
    rateLimitHeaders: false,
  },
  defaultModel: "anthropic/claude-sonnet-5.5",
  /** Shown once when a free (:free) model is chosen; paid models are not covered by it. */
  dataPolicyNote:
    "Free models on OpenRouter may log prompts and responses. See https://openrouter.ai/privacy",
};
