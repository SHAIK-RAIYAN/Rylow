import type { ProviderDef } from "./ollama.js";

/**
 * Anthropic provider definition (Claude 3 / 3.5 / Opus / Sonnet / Haiku).
 * Normative reference: docs/blueprint/providers/PROVIDER_ADAPTERS.md §4.3 & AUTH_AND_CREDENTIALS.md.
 * Note: Auth is strictly API key only via x-api-key header. Claude.ai subscription/OAuth is forbidden.
 */
export const anthropicProvider: ProviderDef = {
  id: "anthropic",
  name: "Anthropic (Claude)",
  family: "anthropic-messages",
  baseUrl: "https://api.anthropic.com/v1",
  authType: "header",
  authHeader: "x-api-key",
  apiKeyEnv: "ANTHROPIC_API_KEY",
  defaultModel: "claude-3-5-sonnet",
  quirks: {
    streamUsage: true,
  },
};
