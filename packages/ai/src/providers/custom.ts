import type { ProviderDef } from "./ollama.js";

/**
 * Factory for creating custom user-configured API providers.
 */
export function createCustomProvider(
  config: Partial<ProviderDef> & { id: string; baseUrl: string },
): ProviderDef {
  return {
    // Everything else the caller set (numCtx, ollamaNative, fallbackFamily, tier, listModels, ...) is kept.
    ...config,
    id: config.id,
    name: config.name ?? `Custom Provider (${config.id})`,
    family: config.family ?? "openai-chat",
    baseUrl: config.baseUrl,
    authType: config.authType ?? "bearer",
    authHeader: config.authHeader,
    apiKeyEnv: config.apiKeyEnv,
    quirks: config.quirks,
    defaultModel: config.defaultModel,
    headers: config.headers,
  };
}
