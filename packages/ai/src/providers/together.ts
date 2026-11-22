import type { ProviderDef } from "./ollama.js";

/**
 * Together AI provider definition.
 * Normative reference: docs/blueprint/providers/PROVIDER_MATRIX.md.
 */
export const togetherProvider: ProviderDef = {
  id: "together",
  name: "Together AI",
  family: "openai-chat",
  baseUrl: "https://api.together.xyz/v1",
  authType: "bearer",
  apiKeyEnv: "TOGETHER_API_KEY",
  defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
  docUrl: "https://docs.together.ai/",
  quirks: {
    streamUsage: true,
  },
};
