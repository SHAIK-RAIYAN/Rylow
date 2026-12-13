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
  defaultModel: "moonshotai/Kimi-K3.1-Pro",
  docUrl: "https://docs.together.ai/",
  quirks: {
    streamUsage: true,
  },
};
