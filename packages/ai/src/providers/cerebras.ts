import type { ProviderDef } from "./ollama.js";

/**
 * Cerebras ultra-fast inference provider definition.
 * Normative reference: docs/blueprint/providers/PROVIDER_MATRIX.md.
 */
export const cerebrasProvider: ProviderDef = {
  id: "cerebras",
  name: "Cerebras",
  family: "openai-chat",
  baseUrl: "https://api.cerebras.ai/v1",
  authType: "bearer",
  apiKeyEnv: "CEREBRAS_API_KEY",
  defaultModel: "llama3.3-70b",
  docUrl: "https://inference-docs.cerebras.ai/",
  quirks: {
    streamUsage: true,
  },
};
