import type { ProviderDef } from "./ollama.js";

/**
 * Groq high-speed LPU inference provider definition.
 * Normative reference: docs/blueprint/providers/PROVIDER_MATRIX.md.
 */
export const groqProvider: ProviderDef = {
  id: "groq",
  name: "Groq",
  family: "openai-chat",
  baseUrl: "https://api.groq.com/openai/v1",
  authType: "bearer",
  apiKeyEnv: "GROQ_API_KEY",
  defaultModel: "openai/gpt-oss-120b",
  docUrl: "https://console.groq.com/docs",
  quirks: {
    streamUsage: true,
    rateLimitHeaders: true,
  },
};
