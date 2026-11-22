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
  defaultModel: "accounts/fireworks/models/llama-v3p3-70b-instruct",
  docUrl: "https://docs.fireworks.ai/",
  quirks: {
    streamUsage: true,
  },
};
