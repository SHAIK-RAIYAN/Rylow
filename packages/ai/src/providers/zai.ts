import type { ProviderDef } from "./ollama.js";

export const ZAI_BASE_URLS = {
  paas: "https://api.z.ai/api/paas/v4", // Supported pay-as-you-go endpoint
} as const;

/**
 * Zhipu AI (GLM / Z.ai) provider definition.
 * Per PROVIDER_MATRIX.md: Only PAYG endpoint is supported because GLM Coding Plan allowlist excludes Rylow.
 * Normative reference: docs/blueprint/providers/PROVIDER_MATRIX.md.
 */
export const zaiProvider: ProviderDef = {
  id: "zai",
  name: "Zhipu AI (GLM)",
  family: "openai-chat",
  baseUrl: ZAI_BASE_URLS.paas,
  authType: "bearer",
  apiKeyEnv: "ZAI_API_KEY",
  defaultModel: "glm-4-plus",
  docUrl: "https://open.bigmodel.cn/dev/api",
  quirks: {
    streamUsage: true,
  },
};
