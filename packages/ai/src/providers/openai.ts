import type { ProviderDef } from "./ollama.js";

export const openaiProvider: ProviderDef = {
  id: "openai",
  name: "OpenAI",
  family: "openai-responses",
  fallbackFamily: "openai-chat",
  baseUrl: "https://api.openai.com/v1",
  authType: "bearer",
  apiKeyEnv: "OPENAI_API_KEY",
  defaultModel: "gpt-6.2-sol",
  quirks: {
    streamUsage: true,
  },
};
