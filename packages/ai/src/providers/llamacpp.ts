import type { ProviderDef } from "./ollama.js";

/**
 * llama.cpp server provider definition.
 * Normative reference: docs/blueprint/providers/PROVIDER_MATRIX.md.
 * Default port: 8080 (http://localhost:8080/v1)
 */
export const llamacppProvider: ProviderDef = {
  id: "llamacpp",
  name: "llama.cpp server",
  family: "openai-chat",
  baseUrl: "http://localhost:8080/v1",
  authType: "none",
  apiKeyEnv: "LLAMACPP_API_KEY",
  defaultModel: "default",
  docUrl: "https://github.com/ggerganov/llama.cpp/tree/master/examples/server",
  quirks: {
    streamUsage: false,
    toolCallIdsMissing: true,
  },
};
