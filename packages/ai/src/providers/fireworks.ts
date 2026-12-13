import type { ProviderDef } from "./ollama.js";

/**
 * Fireworks AI provider definition.
 * Normative reference: docs/blueprint/providers/PROVIDER_MATRIX.md.
 */
export const fireworksProvider: ProviderDef = {
  id: "fireworks",
  name: "Fireworks AI",
  family: "openai-chat",
  baseUrl: "https://api.fireworks.ai/inference/v1",
  authType: "bearer",
  apiKeyEnv: "FIREWORKS_API_KEY",
  defaultModel: "accounts/fireworks/models/glm-5p3",
  docUrl: "https://docs.fireworks.ai/",
  quirks: {
    streamUsage: true,
  },
};
