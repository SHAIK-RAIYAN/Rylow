import type { FallbackResult } from "./types.js";

export interface FallbackChainConfig {
  [model: string]: string[];
}

export const DEFAULT_FALLBACK_CHAINS: FallbackChainConfig = {
  "anthropic/claude-3-5-sonnet": [
    "openai/gpt-4o",
    "google/gemini-2.0-flash",
    "deepseek/deepseek-chat",
    "ollama/qwen2.5-coder",
  ],
  "openai/gpt-4o": [
    "anthropic/claude-3-5-sonnet",
    "google/gemini-2.0-flash",
    "deepseek/deepseek-chat",
    "ollama/qwen2.5-coder",
  ],
  "google/gemini-2.0-flash": [
    "openai/gpt-4o-mini",
    "anthropic/claude-3-5-haiku",
    "deepseek/deepseek-chat",
    "ollama/qwen2.5-coder",
  ],
  "openai/gpt-4o-mini": [
    "google/gemini-2.0-flash",
    "anthropic/claude-3-5-haiku",
    "ollama/qwen2.5-coder",
  ],
};

function parseProvider(modelId: string): string {
  const parts = modelId.split("/");
  return parts.length > 1 ? (parts[0] ?? "unknown") : "unknown";
}

export class FallbackManager {
  private readonly chains: FallbackChainConfig;

  constructor(customChains: FallbackChainConfig = {}) {
    this.chains = {
      ...DEFAULT_FALLBACK_CHAINS,
      ...customChains,
    };
  }

  isFallbackTrigger(error: unknown): boolean {
    if (!error) return false;
    const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();

    return (
      msg.includes("429") ||
      msg.includes("rate limit") ||
      msg.includes("rate_limit") ||
      msg.includes("resource_exhausted") ||
      msg.includes("quota") ||
      msg.includes("503") ||
      msg.includes("overloaded") ||
      msg.includes("service unavailable") ||
      msg.includes("fetch failed") ||
      msg.includes("econnrefused") ||
      msg.includes("network")
    );
  }

  resolveFallback(
    failedModel: string,
    error: unknown,
    availableModels?: string[],
  ): FallbackResult | null {
    if (!this.isFallbackTrigger(error)) {
      return null;
    }

    const chain = this.chains[failedModel] ?? [
      "openai/gpt-4o",
      "google/gemini-2.0-flash",
      "ollama/qwen2.5-coder",
    ];

    const errMessage = error instanceof Error ? error.message : String(error);

    // Pick first candidate in chain that is not the failed model and is available (if list provided)
    for (const candidate of chain) {
      if (candidate === failedModel) continue;
      if (availableModels && availableModels.length > 0 && !availableModels.includes(candidate)) {
        continue;
      }

      return {
        fromModel: failedModel,
        toModel: candidate,
        fromProvider: parseProvider(failedModel),
        toProvider: parseProvider(candidate),
        reason: errMessage,
      };
    }

    return null;
  }

  formatFallbackNotice(result: FallbackResult): string {
    return `[FALLBACK] Switched from ${result.fromModel} to ${result.toModel} (${result.toProvider}): ${result.reason}`;
  }
}
