import type { Effort } from "./types.js";

/**
 * Provider and server quirks configuration.
 * Normative reference: docs/blueprint/providers/PROVIDER_ADAPTERS.md §5
 */
export interface Quirks {
  systemRole?: "system" | "developer" | undefined;
  streamUsage?: boolean | undefined; // send stream_options.include_usage
  reasoningField?: "reasoning_content" | "reasoning" | undefined;
  replayReasoningField?: boolean | undefined; // DeepSeek F1
  stripParams?: string[] | undefined; // xAI F3, Anthropic sampling F5
  effortParam?: { path: string; values: Partial<Record<Effort, string | null>> } | undefined;
  thinkingToggle?: { path: string; on: unknown; off: unknown } | undefined;
  toolCallIdsMissing?: boolean | undefined;
  toolArgsAsObject?: boolean | undefined;
  maxToolsPerRequest?: number | undefined;
  noParallelTools?: boolean | undefined;
  requiresUserAgent?: boolean | undefined;
  rateLimitHeaders?: boolean | undefined;
  imageUrlUnsupported?: boolean | undefined;
  /** Tool-call ids must be exactly 9 [a-zA-Z0-9] characters (Mistral). */
  toolCallIdsAlnum9?: boolean | undefined;
}

/**
 * Default quirks for OpenAI-chat family providers.
 */
export const DEFAULT_OPENAI_CHAT_QUIRKS: Quirks = {
  systemRole: "system",
  streamUsage: true,
};
