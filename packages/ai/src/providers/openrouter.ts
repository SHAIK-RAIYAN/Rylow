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
  defaultModel: "anthropic/claude-3.5-sonnet",
};
