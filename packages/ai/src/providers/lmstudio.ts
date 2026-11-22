import type { ProviderDef } from "./ollama.js";

/**
 * LM Studio local server provider definition.
 * Normative reference: docs/blueprint/providers/PROVIDER_MATRIX.md.
 * Default port: 1234 (http://localhost:1234/v1)
 */
export const lmstudioProvider: ProviderDef = {
  id: "lmstudio",
  name: "LM Studio",
  family: "openai-chat",
  baseUrl: "http://localhost:1234/v1",
  authType: "none",
  apiKeyEnv: "LMSTUDIO_API_KEY",
  defaultModel: "default",
  docUrl: "https://lmstudio.ai/docs",
  quirks: {
    streamUsage: false,
    toolCallIdsMissing: true,
  },
};
