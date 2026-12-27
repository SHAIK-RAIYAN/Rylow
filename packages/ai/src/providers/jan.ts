import type { ProviderDef } from "./ollama.js";

/**
 * Jan local server provider definition (OpenAI-compatible).
 * Default port: 1337 (http://localhost:1337/v1)
 */
export const janProvider: ProviderDef = {
  id: "jan",
  name: "Jan",
  family: "openai-chat",
  baseUrl: "http://localhost:1337/v1",
  authType: "none",
  apiKeyEnv: "JAN_API_KEY",
  docUrl: "https://jan.ai/docs",
  quirks: {
    streamUsage: false,
    toolCallIdsMissing: true,
  },
};
