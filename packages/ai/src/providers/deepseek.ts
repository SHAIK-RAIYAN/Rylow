import type { ProviderDef } from "./ollama.js";

/**
 * DeepSeek provider definition (DeepSeek V4; ids in the seed catalog).
 * Normative reference: docs/blueprint/providers/PROVIDER_ADAPTERS.md §4.1, §5 & PROVIDER_MATRIX.md.
 * Auth is strictly API key via Bearer token (DEEPSEEK_API_KEY).
 *
 * Quirks:
 * - F1: replayReasoningField: true (replays reasoning_content when tools are present)
 * - F2: stripParams: ["temperature", "presence_penalty", "frequency_penalty"] (ignored in thinking mode)
 * - effortParam: maps effort levels to reasoning_effort (minimal/low -> low, medium/high -> high, max -> max)
 */
export const deepseekProvider: ProviderDef = {
  id: "deepseek",
  name: "DeepSeek",
  family: "openai-chat",
  baseUrl: "https://api.deepseek.com/v1",
  authType: "bearer",
  apiKeyEnv: "DEEPSEEK_API_KEY",
  defaultModel: "deepseek-v4-pro",
  docUrl: "https://api-docs.deepseek.com/guides/thinking_mode/",
  quirks: {
    streamUsage: true,
    reasoningField: "reasoning_content",
    replayReasoningField: true,
    stripParams: ["temperature", "presence_penalty", "frequency_penalty"],
    effortParam: {
      path: "reasoning_effort",
      values: {
        minimal: "low",
        low: "low",
        medium: "high",
        high: "high",
        max: "max",
      },
    },
  },
};
