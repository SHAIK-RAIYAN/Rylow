import type { ProviderDef } from "./ollama.js";

/**
 * xAI (Grok) provider definition.
 * Normative reference: docs/blueprint/providers/PROVIDER_ADAPTERS.md §4.2, §5 & PROVIDER_MATRIX.md.
 * Protocol family: openai-responses.
 * Auth is strictly API key via Bearer token (XAI_API_KEY).
 *
 * Quirks (F3):
 * - stripParams: ["presence_penalty", "frequency_penalty", "stop", "temperature"]
 * - include: ["reasoning.encrypted_content"]
 * - effortParam: maps effort levels to reasoning_effort (minimal/low -> low, medium -> medium, high -> high, max -> xhigh)
 */
export const xaiProvider: ProviderDef = {
  id: "xai",
  name: "xAI (Grok)",
  family: "openai-responses",
  baseUrl: "https://api.x.ai/v1",
  authType: "bearer",
  apiKeyEnv: "XAI_API_KEY",
  defaultModel: "grok-2-1212",
  docUrl: "https://docs.x.ai/developers/model-capabilities/text/reasoning",
  quirks: {
    streamUsage: true,
    stripParams: ["presence_penalty", "frequency_penalty", "stop", "temperature"],
    effortParam: {
      path: "reasoning_effort",
      values: {
        minimal: "low",
        low: "low",
        medium: "medium",
        high: "high",
        max: "xhigh",
      },
    },
  },
};
