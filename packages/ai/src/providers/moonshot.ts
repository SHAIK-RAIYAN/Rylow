import type { ProviderDef } from "./ollama.js";

/**
 * Kimi Code plan endpoints (OpenAI-compatible) per https://www.kimi.com/code/docs/en/
 * (checked 2026-12-13): overseas api.kimi.ai, China api.kimi.com. The pay-as-you-go
 * platform (platform.kimi.ai) uses api.moonshot.ai.
 */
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
  defaultModel: "kimi-k3.1-pro",
  docUrl: "https://platform.moonshot.ai/docs",
  quirks: {
    streamUsage: true,
    requiresUserAgent: true,
  },
};
