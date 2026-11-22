import type { ProviderDef } from "./ollama.js";

export const MOONSHOT_BASE_URLS = {
  platform: "https://api.moonshot.ai/v1",
  codingOverseas: "https://api.kimi.ai/coding/v1",
  codingCn: "https://api.kimi.com/coding/v1",
} as const;

/**
 * Moonshot AI / Kimi provider definition.
 * Per PROVIDER_MATRIX.md & F8: Sends honest Rylow User-Agent; spoofing official clients is forbidden.
 * Normative reference: docs/blueprint/providers/PROVIDER_MATRIX.md.
 */
export const moonshotProvider: ProviderDef = {
  id: "moonshot",
  name: "Moonshot AI (Kimi)",
  family: "openai-chat",
  baseUrl: MOONSHOT_BASE_URLS.platform,
  authType: "bearer",
  apiKeyEnv: "MOONSHOT_API_KEY",
  defaultModel: "moonshot-v1-auto",
  docUrl: "https://platform.moonshot.ai/docs",
  quirks: {
    streamUsage: true,
    requiresUserAgent: true,
  },
};
