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
    // Mistral rejects other tool-call ids (code 3280: "must be a-z, A-Z,
    // 0-9 and 9 characters long"); history from other models is remapped.
    toolCallIdsAlnum9: true,
  },
};
