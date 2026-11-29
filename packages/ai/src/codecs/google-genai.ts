import {
  type ContentBlock,
  createRylowError,
  ErrorCode,
  generateEventId,
  generateId,
  type Message,
  type RylowError,
} from "@rylow/protocol";
import { classifyProviderError } from "../error-taxonomy.js";
import type { Quirks } from "../quirks.js";
import { parseSSEStream } from "../sse.js";
import type {
  Effort,
  NormalizedRequest,
  StopReason,
  StreamEvent,
  ToolChoice,
  ToolSpec,
  Usage,
} from "../types.js";

// ============================================================================
// Google GenAI Wire Interfaces
// Reference: https://ai.google.dev/api/generate-content
// ============================================================================

export interface GeminiPart {
  text?: string | undefined;
  thought?: boolean | string | undefined;
  inlineData?:
    | {
        mimeType: string;
        data: string; // base64
      }
    | undefined;
  functionCall?:
    | {
        name: string;
        args: Record<string, unknown>;
      }
    | undefined;
  functionResponse?:
    | {
        name: string;
        response: Record<string, unknown>;
      }
    | undefined;
  thoughtSignature?: string | undefined;
}

export interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

export interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  parameters?: Record<string, unknown> | undefined;
}

export interface GeminiTool {
  functionDeclarations: GeminiFunctionDeclaration[];
}

export interface GeminiToolConfig {
  functionCallingConfig?:
    | {
        mode?: "AUTO" | "ANY" | "NONE" | undefined;
        allowedFunctionNames?: string[] | undefined;
      }
    | undefined;
}

export interface GeminiThinkingConfig {
  thinkingBudget?: number | undefined;
}

export interface GeminiGenerationConfig {
  maxOutputTokens?: number | undefined;
  temperature?: number | undefined;
  topP?: number | undefined;
  stopSequences?: string[] | undefined;
  responseMimeType?: string | undefined;
  responseSchema?: Record<string, unknown> | undefined;
  thinkingConfig?: GeminiThinkingConfig | undefined;
}

export interface GeminiRequestPayload {
  contents: GeminiContent[];
  systemInstruction?:
    | {
        parts: Array<{ text: string }>;
      }
    | undefined;
  tools?: GeminiTool[] | undefined;
  toolConfig?: GeminiToolConfig | undefined;
  generationConfig?: GeminiGenerationConfig | undefined;
}

export interface GeminiChunk {
  candidates?: Array<{
    content?: {
      parts?: GeminiPart[];
      role?: string;
    };
    finishReason?: string;
    safetyRatings?: unknown[];
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
    cachedContentTokenCount?: number;
    thoughtsTokenCount?: number;
  };
  modelVersion?: string;
  error?:
    | {
        code?: number;
        message?: string;
        status?: string;
      }
    | undefined;
}

// ============================================================================
// Mapping Helpers
// ============================================================================

/**
 * Maps standard Rylow reasoning effort levels to Gemini thinkingBudget tokens.
 */
export function mapEffortToThinkingBudget(
  effort: Effort | undefined,
  maxOutputTokens?: number,
): number | undefined {
  if (!effort) return undefined;
  switch (effort) {
    case "minimal":
      return 1024;
    case "low":
      return 2048;
    case "medium":
      return 4096;
    case "high":
      return 8192;
    case "max":
      return maxOutputTokens ? Math.min(16384, Math.floor(maxOutputTokens * 0.75)) : 16384;
    default:
      return undefined;
  }
}

/**
 * Encodes tool choice to Gemini toolConfig.functionCallingConfig.
 */
export function encodeGeminiToolConfig(toolChoice: ToolChoice): GeminiToolConfig | undefined {
  if (toolChoice === "auto") {
    return { functionCallingConfig: { mode: "AUTO" } };
  }
  if (toolChoice === "none") {
    return { functionCallingConfig: { mode: "NONE" } };
  }
  if (typeof toolChoice === "object") {
    if ("required" in toolChoice && toolChoice.required) {
      return { functionCallingConfig: { mode: "ANY" } };
    }
    if ("name" in toolChoice && toolChoice.name) {
      return {
        functionCallingConfig: {
          mode: "ANY",
          allowedFunctionNames: [toolChoice.name],
        },
      };
    }
  }
  return undefined;
}

/**
 * Encodes Rylow canonical history into Gemini contents wire array.
 * Coalesces consecutive same-role turns to enforce strictly alternating turns.
 * Replays thought signatures only when the model matches.
 */
export function encodeGeminiHistory(
  messages: Message[],
  currentModel: string,
  _quirks?: Quirks,
): { contents: GeminiContent[]; systemParts: Array<{ text: string }> } {
  const contents: GeminiContent[] = [];
  const systemParts: Array<{ text: string }> = [];

  // Build index of tool call id -> tool name to populate functionResponse
  const toolNameById = new Map<string, string>();
  for (const msg of messages) {
    for (const b of msg.content) {
      if (b.type === "tool_call") {
        toolNameById.set(b.id, b.name);
      }
    }
  }

  for (const msg of messages) {
    if (msg.role === "system") {
      for (const b of msg.content) {
        if (b.type === "text") {
          systemParts.push({ text: b.text });
        }
      }
      continue;
    }

    if (msg.role === "user") {
      const parts: GeminiPart[] = [];
      for (const b of msg.content) {
        if (b.type === "text") {
          parts.push({ text: b.text });
        } else if (b.type === "image") {
          parts.push({
            inlineData: {
              mimeType: b.mimeType,
              data: b.data,
            },
          });
        }
      }
      if (parts.length > 0) {
        contents.push({ role: "user", parts });
      }
      continue;
    }

    if (msg.role === "assistant") {
      const parts: GeminiPart[] = [];
      let pendingThoughtSig: string | undefined;

      for (const b of msg.content) {
        if (b.type === "text") {
          parts.push({ text: b.text });
        } else if (b.type === "reasoning") {
          // Replay thought signature only if same model (Invariant 2)
          if ((!b.model || b.model === currentModel) && b.opaque) {
            pendingThoughtSig = b.opaque;
          }
          if (b.text) {
            parts.push({ text: b.text, thought: true });
          }
        } else if (b.type === "tool_call") {
          let parsedArgs: Record<string, unknown> = {};
          if (typeof b.args === "string") {
            try {
              parsedArgs = JSON.parse(b.args);
            } catch {
              parsedArgs = { raw: b.args };
            }
          } else if (b.args && typeof b.args === "object") {
            parsedArgs = b.args as Record<string, unknown>;
          }

          const callPart: GeminiPart = {
            functionCall: {
              name: b.name,
              args: parsedArgs,
            },
          };
          if (pendingThoughtSig) {
            callPart.thoughtSignature = pendingThoughtSig;
            pendingThoughtSig = undefined;
          }
          parts.push(callPart);
        }
      }

      if (parts.length > 0) {
        contents.push({ role: "model", parts });
      }
      continue;
    }

    if (msg.role === "tool") {
      // In Gemini, tool results are parts with functionResponse, submitted under role "user"
      const parts: GeminiPart[] = [];
      for (const b of msg.content) {
        if (b.type === "tool_result") {
          const fnName = toolNameById.get(b.toolCallId) ?? "tool_result";
          const rawContent = typeof b.content === "string" ? b.content : JSON.stringify(b.content);
          const wrapped = `<untrusted source="tool_result" id="${b.toolCallId}">\n${rawContent}\n</untrusted>`;

          const isErr = !(b as { ok?: boolean }).ok || Boolean((b as { error?: string }).error);
          parts.push({
            functionResponse: {
              name: fnName,
              response: {
                output: wrapped,
                ...(isErr ? { isError: true } : {}),
              },
            },
          });
        }
      }

      if (parts.length > 0) {
        contents.push({ role: "user", parts });
      }
    }
  }

  // Coalesce consecutive turns with the same role into unified turn
  const coalesced: GeminiContent[] = [];
  for (const turn of contents) {
    const last = coalesced[coalesced.length - 1];
    if (last && last.role === turn.role) {
      last.parts.push(...turn.parts);
    } else {
      coalesced.push({
        role: turn.role,
        parts: [...turn.parts],
      });
    }
  }

  return { contents: coalesced, systemParts };
}

/**
 * Builds request path and Gemini wire payload for streamGenerateContent.
 */
export function buildGeminiRequest(
  req: NormalizedRequest,
  quirks?: Quirks,
): { urlPath: string; body: GeminiRequestPayload } {
  const { contents, systemParts } = encodeGeminiHistory(req.messages, req.model.id, quirks);

  // Combine system parts from request and messages
  const allSystemTexts: string[] = [];
  for (const part of req.system) {
    allSystemTexts.push(part.text);
  }
  for (const part of systemParts) {
    allSystemTexts.push(part.text);
  }

  const payload: GeminiRequestPayload = {
    contents,
  };

  if (allSystemTexts.length > 0) {
    payload.systemInstruction = {
      parts: allSystemTexts.map((text) => ({ text })),
    };
  }

  if (req.tools.length > 0) {
    payload.tools = [
      {
        functionDeclarations: req.tools.map((t: ToolSpec) => ({
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        })),
      },
    ];

    const toolConfig = encodeGeminiToolConfig(req.toolChoice);
    if (toolConfig) {
      payload.toolConfig = toolConfig;
    }
  }

  const generationConfig: GeminiGenerationConfig = {
    maxOutputTokens: req.maxOutputTokens,
  };

  if (req.temperature !== undefined) {
    generationConfig.temperature = req.temperature;
  }
  if (req.topP !== undefined) {
    generationConfig.topP = req.topP;
  }
  if (req.stop && req.stop.length > 0) {
    generationConfig.stopSequences = req.stop;
  }
  if (req.responseFormat?.type === "json_schema") {
    generationConfig.responseMimeType = "application/json";
    generationConfig.responseSchema = req.responseFormat.schema;
  }

  // Thinking config
  if (!req.model.caps.thinkingDisable) {
    const thinkingBudget = mapEffortToThinkingBudget(req.effort, req.maxOutputTokens);
    if (thinkingBudget !== undefined || req.model.caps.reasoning) {
      generationConfig.thinkingConfig = {
        thinkingBudget: thinkingBudget ?? 2048,
      };
    }
  }

  payload.generationConfig = generationConfig;

  // Endpoint path with SSE parameter
  const urlPath = `/models/${req.model.id}:streamGenerateContent?alt=sse`;

  return { urlPath, body: payload };
}

// ============================================================================
// Streaming Parser
// ============================================================================

export interface GeminiStreamOptions {
  model: string;
  quirks?: Quirks | undefined;
}

/**
 * Parses Gemini SSE stream from streamGenerateContent?alt=sse into canonical StreamEvents.
 */
export async function* parseGeminiStream(
  stream: AsyncIterable<Uint8Array | string>,
  options: GeminiStreamOptions,
): AsyncIterable<StreamEvent> {
  let emittedStart = false;
  let toolCallIndex = 0;
  let fullText = "";
  let fullReasoning = "";
  let lastThoughtSig: string | undefined;
  const toolCallsEmitted: Array<{
    id: string;
    name: string;
    args: unknown;
  }> = [];

  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens: number | undefined;
  let reasoningTokens: number | undefined;
  let finishReason: string | undefined;
  let seenTerminal = false;

  for await (const sse of parseSSEStream(stream)) {
    if (!sse.data) continue;
    if (sse.data.trim() === "[DONE]") break;

    let chunk: GeminiChunk;
    try {
      chunk = JSON.parse(sse.data) as GeminiChunk;
    } catch {
      continue;
    }

    if (chunk.error) {
      const err = chunk.error as { code?: number; message?: string; status?: string };
      throw classifyProviderError(
        {
          status: err.code ?? 500,
          message: err.message ?? "Gemini stream error",
        },
        { provider: "google" },
      );
    }

    if (!emittedStart) {
      emittedStart = true;
      yield {
        type: "start",
        model: chunk.modelVersion ?? options.model,
      };
    }

    // Process usageMetadata
    if (chunk.usageMetadata) {
      if (chunk.usageMetadata.promptTokenCount !== undefined) {
        inputTokens = chunk.usageMetadata.promptTokenCount;
      }
      if (chunk.usageMetadata.candidatesTokenCount !== undefined) {
        outputTokens = chunk.usageMetadata.candidatesTokenCount;
      }
      if (chunk.usageMetadata.cachedContentTokenCount !== undefined) {
        cacheReadTokens = chunk.usageMetadata.cachedContentTokenCount;
      }
      if (chunk.usageMetadata.thoughtsTokenCount !== undefined) {
        reasoningTokens = chunk.usageMetadata.thoughtsTokenCount;
      }
    }

    const candidate = chunk.candidates?.[0];
    if (candidate) {
      if (candidate.finishReason) {
        finishReason = candidate.finishReason;
        seenTerminal = true;
      }

      const parts = candidate.content?.parts;
      if (parts && Array.isArray(parts)) {
        for (const part of parts) {
          // Thought signature
          if (part.thoughtSignature) {
            lastThoughtSig = part.thoughtSignature;
          }

          // Thinking / reasoning block
          if (part.thought === true || typeof part.thought === "string") {
            const reasoningText =
              typeof part.thought === "string" ? part.thought : (part.text ?? "");
            if (reasoningText) {
              fullReasoning += reasoningText;
              yield {
                type: "reasoning.delta",
                text: reasoningText,
              };
            }
          } else if (part.text) {
            fullText += part.text;
            yield {
              type: "text.delta",
              text: part.text,
            };
          }

          // Function call (arrives whole in Gemini)
          if (part.functionCall) {
            const idx = toolCallIndex++;
            const synthesizedId = `call_${idx}_${part.functionCall.name}`;
            const argsObj = part.functionCall.args ?? {};
            const argsJson = JSON.stringify(argsObj);

            toolCallsEmitted.push({
              id: synthesizedId,
              name: part.functionCall.name,
              args: argsObj,
            });

            yield {
              type: "tool_call.start",
              index: idx,
              id: synthesizedId,
              name: part.functionCall.name,
            };

            yield {
              type: "tool_call.args.delta",
              index: idx,
              json: argsJson,
            };

            yield {
              type: "tool_call.end",
              index: idx,
              args: argsObj,
              argsRaw: argsJson,
              valid: true,
            };
          }
        }
      }
    }
  }

  if (!seenTerminal) {
    throw createRylowError({
      code: ErrorCode.PROVIDER_STREAM_TRUNCATED,
      class: "provider",
      retryable: true,
      userMessage:
        "Gemini stream ended unexpectedly without finishReason marker (PROVIDER_STREAM_TRUNCATED).",
      audience: "user",
    });
  }

  if (!emittedStart) {
    yield {
      type: "start",
      model: options.model,
    };
  }

  // Emit reasoning.done if thinking occurred
  if (fullReasoning || lastThoughtSig) {
    yield {
      type: "reasoning.done",
      block: {
        type: "reasoning",
        text: fullReasoning,
        ...(lastThoughtSig ? { opaque: lastThoughtSig } : {}),
      },
    };
  }

  // Emit usage
  const usage: Usage = {
    inputTokens,
    outputTokens,
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  };
  yield {
    type: "usage",
    usage,
  };

  // Map stop reason
  let stopReason: StopReason = "end_turn";
  if (toolCallsEmitted.length > 0) {
    stopReason = "tool_use";
  } else if (finishReason === "MAX_TOKENS") {
    stopReason = "max_tokens";
  } else if (
    finishReason === "SAFETY" ||
    finishReason === "RECITATION" ||
    finishReason === "BLOCKLIST"
  ) {
    stopReason = "content_filter";
  } else if (finishReason === "STOP") {
    stopReason = "end_turn";
  }

  // Construct final message
  const contentBlocks: ContentBlock[] = [];
  if (fullReasoning || lastThoughtSig) {
    contentBlocks.push({
      type: "reasoning",
      text: fullReasoning,
      ...(lastThoughtSig ? { opaque: lastThoughtSig } : {}),
    });
  }
  if (fullText) {
    contentBlocks.push({
      type: "text",
      text: fullText,
    });
  }
  for (const tc of toolCallsEmitted) {
    contentBlocks.push({
      type: "tool_call",
      id: tc.id,
      name: tc.name,
      args: tc.args as Record<string, unknown>,
    });
  }

  const message: Message = {
    id: generateId("msg"),
    role: "assistant",
    content: contentBlocks,
  };

  yield {
    type: "end",
    stopReason,
    message,
  };
}

// ============================================================================
// Error Parsing
// ============================================================================

/**
 * Maps Google GenAI HTTP errors onto Rylow's taxonomy.
 */
export function parseGeminiError(status: number, bodyText: string): RylowError {
  let parsed: {
    error?: {
      code?: number;
      message?: string;
      status?: string;
      details?: unknown[];
    };
  } | null = null;

  try {
    parsed = JSON.parse(bodyText);
  } catch {
    // raw text body
  }

  const errObj = parsed?.error;
  const message = errObj?.message || bodyText || "Google GenAI API error";
  const gStatus = errObj?.status?.toUpperCase();

  // 1. Quota / Rate limit (RESOURCE_EXHAUSTED)
  if (gStatus === "RESOURCE_EXHAUSTED" || status === 429) {
    let isDailyExhausted = false;
    if (Array.isArray(errObj?.details)) {
      for (const d of errObj.details) {
        if (typeof d === "object" && d !== null) {
          const detail = d as Record<string, unknown>;
          const violations = detail.violations;
          if (Array.isArray(violations)) {
            for (const v of violations) {
              if (typeof v === "object" && v !== null) {
                const violation = v as Record<string, unknown>;
                if (typeof violation.quotaId === "string" && violation.quotaId.includes("PerDay")) {
                  isDailyExhausted = true;
                  break;
                }
              }
            }
          }
          if (typeof detail.quotaId === "string" && detail.quotaId.includes("PerDay")) {
            isDailyExhausted = true;
            break;
          }
        }
      }
    }

    if (isDailyExhausted) {
      return createRylowError({
        code: ErrorCode.PROVIDER_QUOTA,
        class: "provider",
        userMessage: "Daily free-tier quota exhausted for this model.",
        retryable: false,
        eventId: generateEventId(),
      });
    }

    return createRylowError({
      code: ErrorCode.PROVIDER_QUOTA,
      class: "provider",
      userMessage: `Google Gemini quota/rate limit: ${message}`,
      retryable: true,
      eventId: generateEventId(),
    });
  }

  // 2. Authentication / Permission
  if (
    gStatus === "UNAUTHENTICATED" ||
    gStatus === "PERMISSION_DENIED" ||
    status === 401 ||
    status === 403
  ) {
    return createRylowError({
      code: ErrorCode.PROVIDER_AUTH,
      class: "auth",
      userMessage: `Google Gemini authentication failed (${status}): ${message}`,
      retryable: false,
      eventId: generateEventId(),
    });
  }

  // 3. Invalid argument / request
  if (gStatus === "INVALID_ARGUMENT" || status === 400) {
    return createRylowError({
      code: ErrorCode.PROVIDER_REQUEST,
      class: "provider",
      userMessage: `Google Gemini invalid argument: ${message}`,
      retryable: false,
      eventId: generateEventId(),
    });
  }

  // 4. Not found
  if (gStatus === "NOT_FOUND" || status === 404) {
    return createRylowError({
      code: ErrorCode.PROVIDER_MODEL_NOT_FOUND,
      class: "provider",
      userMessage: `Google Gemini resource not found: ${message}`,
      retryable: false,
      eventId: generateEventId(),
    });
  }

  // 5. Server error / Unavailable
  if (gStatus === "UNAVAILABLE" || status >= 500) {
    return createRylowError({
      code: ErrorCode.PROVIDER_RETRYABLE,
      class: "provider",
      userMessage: `Google Gemini service temporarily unavailable (${status}): ${message}`,
      retryable: true,
      eventId: generateEventId(),
    });
  }

  // Default provider request error
  return createRylowError({
    code: ErrorCode.PROVIDER_REQUEST,
    class: "provider",
    userMessage: `Google Gemini request failed (${status}): ${message}`,
    retryable: status === 408,
    eventId: generateEventId(),
  });
}
