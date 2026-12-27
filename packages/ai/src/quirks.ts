import type { Effort } from "./types.js";

/**
 * Provider and server quirks configuration.
 * Normative reference: docs/blueprint/providers/PROVIDER_ADAPTERS.md §5
 */
export interface Quirks {
  systemRole?: "system" | "developer" | undefined;
  streamUsage?: boolean | undefined; // send stream_options.include_usage
  replayReasoningField?: boolean | undefined; // DeepSeek F1
  stripParams?: string[] | undefined; // xAI F3, Anthropic sampling F5
  /** Native effort value per canonical level (null: never send that level). */
  effortParam?: { values: Partial<Record<Effort, string | null>> } | undefined;
  /** The server sends no usable tool-call ids (empty or repeated): always mint our own. */
  toolCallIdsMissing?: boolean | undefined;
  noParallelTools?: boolean | undefined;
  /** The server rejects or ignores `tool_choice` (Ollama's /v1): never send it. */
  noToolChoice?: boolean | undefined;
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
