import type { ProviderDef } from "./ollama.js";

/**
 * vLLM high-throughput local inference provider definition.
 * Normative reference: docs/blueprint/providers/PROVIDER_MATRIX.md.
 * Default port: 8000 (http://localhost:8000/v1)
 */
export const vllmProvider: ProviderDef = {
  id: "vllm",
  name: "vLLM",
  family: "openai-chat",
  baseUrl: "http://localhost:8000/v1",
  authType: "none",
  apiKeyEnv: "VLLM_API_KEY",
  defaultModel: "default",
  docUrl: "https://docs.vllm.ai/",
  quirks: {
    streamUsage: true,
    toolCallIdsMissing: false,
  },
};
