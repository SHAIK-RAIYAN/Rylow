import type { ProviderDef } from "./ollama.js";

export const MISTRAL_BASE_URLS = {
  default: "https://api.mistral.ai/v1",
  codestral: "https://codestral.mistral.ai/v1",
} as const;

/**
 * Mistral AI provider definition (Mistral Large, Codestral, Pixtral).
 * Normative reference: docs/blueprint/providers/PROVIDER_MATRIX.md.
 */
export const mistralProvider: ProviderDef = {
  id: "mistral",
  name: "Mistral AI",
  family: "openai-chat",
  baseUrl: MISTRAL_BASE_URLS.default,
  authType: "bearer",
  apiKeyEnv: "MISTRAL_API_KEY",
  defaultModel: "mistral-large-latest",
  docUrl: "https://docs.mistral.ai/",
  quirks: {
    streamUsage: true,
  },
};
