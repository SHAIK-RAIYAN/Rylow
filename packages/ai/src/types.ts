import type {
  ContentBlock,
  EffortMapping,
  Message,
  ModelAvailability,
  ModelEvidence,
  ModelFreeTier,
  ModelLifecycle,
  ModelPricing,
  ModelSource,
  RylowError,
  SeedCatalog,
} from "@rylow/protocol";

export type {
  ContentBlock,
  EffortMapping,
  Message,
  ModelAvailability,
  ModelEvidence,
  ModelFreeTier,
  ModelLifecycle,
  ModelPricing,
  ModelSource,
  RylowError,
  SeedCatalog,
};

export type ProtocolFamily =
  | "openai-chat"
  | "openai-responses"
  | "anthropic-messages"
  | "google-genai"
  | "bedrock-converse";

export interface ModelCaps {
  tools: boolean;
  parallelTools: boolean;
  reasoning: boolean | EffortMapping | null;
  toolChoice?: boolean | undefined;
  samplingParams?: boolean | undefined;
  prefill?: boolean | undefined;
  thinkingDisable?: boolean | undefined;
  streaming?: boolean | undefined;
  forcedToolChoice?: boolean | undefined;
  vision?: boolean | undefined;
  jsonSchema?: boolean | undefined;
  promptCache?: "none" | "implicit" | "explicit" | undefined;
}

export interface ModelCost {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
  cacheReadPerMillionUsd?: number | undefined;
  cacheWritePerMillionUsd?: number | undefined;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  family: ProtocolFamily;
  contextWindow: number | null;
  maxOutput: number | null;
  caps: ModelCaps;
  cost?: ModelCost | undefined;
  tier?: "free" | "paid" | undefined;
  ref?: string | undefined;
  displayName?: string | undefined;
  pricing?: ModelPricing | null | undefined;
  freeTier?: ModelFreeTier | null | undefined;
  availability?: ModelAvailability | undefined;
  lifecycle?: ModelLifecycle | undefined;
  evidence?: ModelEvidence | undefined;
  verifiedAt?: string | undefined;
  source?: ModelSource | undefined;
}

export interface SystemPart {
  text: string;
  cacheHint?: boolean | undefined;
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  strict?: boolean | undefined;
}

export type ToolChoice = "auto" | "none" | { required: true } | { name: string };

export type Effort = "minimal" | "low" | "medium" | "high" | "max";

export type ModelRole =
  | "main"
  | "plan"
  | "subagent"
  | "review"
  | "summarize"
  | "title"
  | "verifier"
  | "compact"
  | "router";

export interface RequestMetadata {
  sessionId: string;
  agentId: string;
  role: ModelRole;
}

export interface NormalizedRequest {
  model: ModelInfo;
  system: SystemPart[];
  messages: Message[];
  tools: ToolSpec[];
  toolChoice: ToolChoice;
  effort?: Effort | undefined;
  maxOutputTokens: number;
  responseFormat?:
    | { type: "json_schema"; schema: Record<string, unknown>; name: string }
    | undefined;
  temperature?: number | undefined;
  topP?: number | undefined;
  presencePenalty?: number | undefined;
  frequencyPenalty?: number | undefined;
  stop?: string[] | undefined;
  metadata: RequestMetadata;
  providerOptions?: Record<string, unknown> | undefined;
}

export type StopReason =
  | "end_turn"
  | "tool_use"
  | "max_tokens"
  | "content_filter"
  | "refusal"
  | "pause"
  | "stop_sequence"
  | "cancelled"
  | "error";

/**
 * Token usage of one request, the same for every provider:
 * `inputTokens` is the UNCACHED input; cache reads and writes are counted apart in
 * `cacheReadTokens` / `cacheWriteTokens`. Prompt size = input + cacheRead + cacheWrite.
 * Codecs normalize: OpenAI, OpenRouter and Gemini report the prompt count including cached
 * tokens, so the codec subtracts them; Anthropic already excludes them.
 */
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number | undefined;
  cacheWriteTokens?: number | undefined;
  /** Part of cacheWriteTokens written with the 1 hour TTL (Anthropic; billed at 2x input). */
  cacheWrite1hTokens?: number | undefined;
  reasoningTokens?: number | undefined;
  costUsd?: number | undefined;
  costSource?: "catalog" | "provider-reported" | "unknown" | "free" | undefined;
  estimated?: boolean | undefined;
}

export type StreamEvent =
  | { type: "start"; requestId?: string | undefined; model: string }
  | { type: "text.delta"; text: string }
  | { type: "reasoning.delta"; text?: string | undefined }
  | { type: "reasoning.done"; block: Extract<ContentBlock, { type: "reasoning" }> }
  | { type: "tool_call.start"; index: number; id: string; name: string }
  | { type: "tool_call.args.delta"; index: number; json: string }
  | { type: "tool_call.end"; index: number; args: unknown; argsRaw: string; valid: boolean }
  | {
      type: "compaction";
      block: { type: "compaction_item"; provider: string; model: string; opaque: string };
    }
  | { type: "usage"; usage: Usage }
  /**
   * The request failed mid-stream and is being run again: drop every event since
   * the last `start` (text, reasoning, tool calls) before the next attempt arrives.
   */
  | { type: "reset"; reason: string }
  | { type: "end"; stopReason: StopReason; message: Message };

export interface ModelClient {
  stream(req: NormalizedRequest, signal?: AbortSignal): AsyncIterable<StreamEvent>;
  countTokens?(req: NormalizedRequest): Promise<number>;
}
