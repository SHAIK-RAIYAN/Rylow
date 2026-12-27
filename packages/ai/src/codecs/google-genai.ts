import {
  type ContentBlock,
  createRylowError,
  ErrorCode,
  generateEventId,
  generateId,
  type Message,
  type RylowError,
} from "@rylow/protocol";
import { catalogEffortValue } from "../effort.js";
import { streamTruncatedError } from "../error-taxonomy.js";
import { sameModelId } from "../model-id.js";
import type { Quirks } from "../quirks.js";
import { parseSSEStream } from "../sse.js";
import { sanitizeForGemini } from "../tool-schema.js";
import type {
  Effort,
  NormalizedRequest,
  StopReason,
  StreamEvent,
  ToolChoice,
  ToolSpec,
  Usage,
} from "../types.js";
import { wrapUntrustedToolResult } from "../untrusted.js";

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
        id?: string | undefined;
        name: string;
        args: Record<string, unknown>;
      }
    | undefined;
  functionResponse?:
    | {
        id?: string | undefined;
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
  includeThoughts?: boolean | undefined;
  thinkingBudget?: number | undefined;
  thinkingLevel?: string | undefined;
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
  promptFeedback?: { blockReason?: string; blockReasonMessage?: string };
  error?: { code?: number; message?: string; status?: string };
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
      // The message is this model's own when it carries one of its reasoning blocks.
      const ownMessage = msg.content.some(
        (c) =>
          c.type === "reasoning" &&
          (c.model
            ? sameModelId(c.model, currentModel, c.provider, "google")
            : c.provider === undefined || c.provider === "google"),
      );
      const hasCallSignatures = msg.content.some((c) => c.type === "tool_call" && c.signature);
      let firstCall = true;

      for (const b of msg.content) {
        if (b.type === "text") {
          parts.push({ text: b.text });
        } else if (b.type === "reasoning") {
          // Replay a thought signature and thought text only from the same model
          // (Invariant 2). A legacy block with no model counts as Gemini's.
          const ownThought = b.model
            ? sameModelId(b.model, currentModel, b.provider, "google")
            : b.provider === undefined || b.provider === "google";
          if (ownThought && b.opaque && !hasCallSignatures) {
            pendingThoughtSig = b.opaque;
          }
          if (b.text && ownThought) {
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
              ...(isGeminiIssuedId(b.id) ? { id: b.id } : {}),
              name: b.name,
              args: parsedArgs,
            },
          };
          if (ownMessage && b.signature) {
            callPart.thoughtSignature = b.signature;
          } else if (pendingThoughtSig) {
            callPart.thoughtSignature = pendingThoughtSig;
            pendingThoughtSig = undefined;
          } else if (firstCall && !ownMessage && requiresThoughtSignature(currentModel)) {
            // A call another model made has no signature, and Gemini 3+ rejects that with a 400.
            // The documented escape hatch is this placeholder; answer quality may drop.
            callPart.thoughtSignature = SKIP_THOUGHT_SIGNATURE;
          }
          firstCall = false;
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
          const fnName = toolNameById.get(b.toolCallId) ?? b.name;
          const rawContent =
            typeof b.content === "string"
              ? b.content
              : b.content
                  .filter((c): c is Extract<ContentBlock, { type: "text" }> => c.type === "text")
                  .map((c) => c.text)
                  .join("\n");
          const wrapped = wrapUntrustedToolResult(b.toolCallId, rawContent);

          const isErr = !b.ok || Boolean(b.error);
          parts.push({
            functionResponse: {
              ...(isGeminiIssuedId(b.toolCallId) ? { id: b.toolCallId } : {}),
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

/** JSON Schema keywords Gemini's OpenAPI-subset `parameters` rejects. */
const GEMINI_FORBIDDEN_KEYS = new Set([
  "$schema",
  "additionalProperties",
  "propertyNames",
  "default",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "$ref",
  "$defs",
  "examples",
]);

/**
 * Rewrites a zod-generated JSON Schema into the subset Gemini accepts for
 * function `parameters` (otherwise every request with tools returns 400):
 * drops unsupported keywords, drops min/max bounds at or beyond MAX_SAFE_INTEGER (2^53 - 1), turns
 * `const` into a one-value `enum`, and collapses a string-or-array `anyOf`
 * (e.g. "one path or many") to the string form.
 */
export function sanitizeSchemaForGemini(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(sanitizeSchemaForGemini);
  if (!schema || typeof schema !== "object") return schema;

  const src = schema as Record<string, unknown>;
  const anyOf = src.anyOf;
  if (Array.isArray(anyOf) && anyOf.length === 2) {
    const types = anyOf.map((s) => (s as { type?: unknown } | null)?.type);
    const stringIdx = types.indexOf("string");
    if (stringIdx >= 0 && types.includes("array")) {
      const { anyOf: _drop, ...rest } = src;
      return sanitizeSchemaForGemini({ ...rest, ...(anyOf[stringIdx] as object) });
    }
  }

  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(src)) {
    if (GEMINI_FORBIDDEN_KEYS.has(key)) continue;
    if ((key === "minimum" || key === "maximum") && typeof value === "number") {
      // zod emits +-(2^53 - 1) (MAX_SAFE_INTEGER) as the bound of .int().
      if (Math.abs(value) >= Number.MAX_SAFE_INTEGER) continue;
    }
    if (key === "const") {
      out.enum = [value];
      continue;
    }
    if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
      const props: Record<string, unknown> = {};
      for (const [name, propSchema] of Object.entries(value as Record<string, unknown>)) {
        props[name] = sanitizeSchemaForGemini(propSchema);
      }
      out.properties = props;
      continue;
    }
    out[key] = sanitizeSchemaForGemini(value);
  }
  return out;
}

/**
 * Gemini needs `properties` on every OBJECT schema, so it cannot express a
 * free-form map (zod `record`, MCP `type: "object"` with no fields). Returns
 * the pruned schema, or undefined when the node cannot be represented.
 * Optional unrepresentable properties are dropped; a required one makes the
 * enclosing object unrepresentable.
 */
function pruneForGemini(node: unknown): unknown {
  if (!node || typeof node !== "object" || Array.isArray(node)) return node;
  const src = node as Record<string, unknown>;
  if (src.type === "object") {
    const props = src.properties;
    if (!props || typeof props !== "object") return undefined;
    const required = Array.isArray(src.required) ? (src.required as string[]) : [];
    const kept: Record<string, unknown> = {};
    for (const [name, sub] of Object.entries(props as Record<string, unknown>)) {
      const pruned = pruneForGemini(sub);
      if (pruned === undefined) {
        if (required.includes(name)) return undefined;
        continue;
      }
      kept[name] = pruned;
    }
    if (Object.keys(kept).length === 0) return undefined;
    const out: Record<string, unknown> = { ...src, properties: kept };
    if (required.length > 0) {
      const live = required.filter((name) => name in kept);
      if (live.length > 0) out.required = live;
      else delete out.required;
    }
    return out;
  }
  if (src.type === "array" && src.items !== undefined) {
    const items = pruneForGemini(src.items);
    return items === undefined ? undefined : { ...src, items };
  }
  if (Array.isArray(src.anyOf)) {
    const variants = src.anyOf.map(pruneForGemini);
    return variants.includes(undefined) ? undefined : { ...src, anyOf: variants };
  }
  return src;
}

/**
 * Gemini `parameters` for one tool. `usable: false` means the tool needs a
 * free-form object Gemini cannot express, so it is left out of the request
 * rather than failing every call with a 400. A tool with no (expressible)
 * parameters is sent without `parameters`.
 */
export function geminiFunctionParameters(inputSchema: unknown): {
  usable: boolean;
  parameters?: Record<string, unknown>;
} {
  const sanitized = sanitizeSchemaForGemini(sanitizeForGemini(inputSchema)) as
    | Record<string, unknown>
    | undefined;
  if (sanitized?.type !== "object") return { usable: true };
  const props = sanitized.properties;
  if (!props || typeof props !== "object" || Object.keys(props).length === 0) {
    return { usable: true };
  }
  const pruned = pruneForGemini(sanitized);
  if (pruned !== undefined) return { usable: true, parameters: pruned as Record<string, unknown> };
  // Every property was unrepresentable. Optional ones are simply dropped.
  const required = Array.isArray(sanitized.required) ? (sanitized.required as string[]) : [];
  const blocked = Object.entries(props as Record<string, unknown>).some(
    ([name, sub]) => pruneForGemini(sub) === undefined && required.includes(name),
  );
  return blocked ? { usable: false } : { usable: true };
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

  const declarations: GeminiFunctionDeclaration[] = [];
  for (const t of req.tools as ToolSpec[]) {
    const { usable, parameters } = geminiFunctionParameters(t.inputSchema);
    if (!usable) continue;
    declarations.push({
      name: t.name,
      description: t.description,
      ...(parameters ? { parameters } : {}),
    });
  }

  if (declarations.length > 0) {
    payload.tools = [{ functionDeclarations: declarations }];

    const toolConfig = encodeGeminiToolConfig(req.toolChoice);
    const named = toolConfig?.functionCallingConfig?.allowedFunctionNames;
    // A forced tool that was left out of the request would be a 400.
    if (toolConfig && !named?.some((n) => !declarations.some((d) => d.name === n))) {
      payload.toolConfig = toolConfig;
    }
  }

  const generationConfig: GeminiGenerationConfig = {};
  if (req.maxOutputTokens > 0) generationConfig.maxOutputTokens = req.maxOutputTokens;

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
    // Same OpenAPI subset as tool parameters ($schema, additionalProperties, ... are rejected).
    generationConfig.responseSchema = sanitizeSchemaForGemini(req.responseFormat.schema) as Record<
      string,
      unknown
    >;
  }

  // Thinking config. Models whose catalog entry maps effort to
  // thinkingConfig.thinkingLevel (Gemini 3.x / 4) get that level, and nothing
  // when no level is set or mapped (the model default applies).
  const reasoning = req.model.caps.reasoning;
  const usesThinkingLevel =
    typeof reasoning === "object" &&
    reasoning !== null &&
    (reasoning as { param?: unknown }).param === "thinkingConfig.thinkingLevel";
  if (usesThinkingLevel) {
    const level = catalogEffortValue(reasoning, req.effort);
    generationConfig.thinkingConfig = {
      includeThoughts: true,
      ...(level ? { thinkingLevel: level } : {}),
    };
  } else if (req.model.caps.reasoning && !req.model.caps.thinkingDisable) {
    // Only thinking models get a thinkingConfig. No effort set: omit the budget so the
    // model's own (dynamic) default applies.
    const thinkingBudget = mapEffortToThinkingBudget(req.effort, req.maxOutputTokens);
    generationConfig.thinkingConfig = {
      includeThoughts: true,
      ...(thinkingBudget !== undefined ? { thinkingBudget } : {}),
    };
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
    signature?: string | undefined;
  }> = [];

  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens: number | undefined;
  let reasoningTokens: number | undefined;
  let finishReason: string | undefined;

  for await (const sse of parseSSEStream(stream)) {
    if (!sse.data) continue;
    if (sse.data.trim() === "[DONE]") break;

    let chunk: GeminiChunk;
    try {
      chunk = JSON.parse(sse.data) as GeminiChunk;
    } catch {
      continue;
    }

    // An error object inside the stream ends the turn like an HTTP error would.
    if (chunk.error) {
      throw parseGeminiError(Number(chunk.error.code) || 500, sse.data);
    }

    if (!emittedStart) {
      emittedStart = true;
      yield {
        type: "start",
        model: chunk.modelVersion ?? options.model,
      };
    }

    // The prompt itself was blocked: no candidates will follow.
    if (chunk.promptFeedback?.blockReason) {
      throw geminiBlockedError(
        chunk.promptFeedback.blockReason,
        chunk.promptFeedback.blockReasonMessage,
      );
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
            // Gemini 3+ sends an id; otherwise mint a unique one (an index-based
            // id would repeat every turn and collide in the session history).
            const synthesizedId = part.functionCall.id ?? `call_${crypto.randomUUID()}`;
            const argsObj = part.functionCall.args ?? {};
            const argsJson = JSON.stringify(argsObj);

            toolCallsEmitted.push({
              id: synthesizedId,
              name: part.functionCall.name,
              args: argsObj,
              // Each call keeps the signature of its own part (parallel calls: usually the first).
              ...(part.thoughtSignature ? { signature: part.thoughtSignature } : {}),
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

  // A candidate with finishReason is Gemini's terminal marker.
  if (finishReason === undefined) throw streamTruncatedError("google");

  // Emit usage first: a blocked or malformed turn is still billed.
  // candidatesTokenCount excludes thinking; thoughts are billed as output.
  const usage: Usage = {
    // promptTokenCount includes cached content: report only the uncached part.
    inputTokens: Math.max(0, inputTokens - (cacheReadTokens ?? 0)),
    outputTokens: outputTokens + (reasoningTokens ?? 0),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
  };
  yield {
    type: "usage",
    usage,
  };

  if (finishReason === "MALFORMED_FUNCTION_CALL") {
    throw createRylowError({
      code: ErrorCode.PROVIDER_STREAM_PARSE,
      class: "provider",
      retryable: true,
      userMessage: "Gemini produced a malformed function call. Try again or rephrase the request.",
      audience: "user",
      cause: { provider: "google", message: "finishReason MALFORMED_FUNCTION_CALL" },
    });
  }
  if (finishReason === "SAFETY" || finishReason === "PROHIBITED_CONTENT") {
    throw geminiBlockedError(finishReason);
  }

  // Emit reasoning.done if thinking occurred
  if (fullReasoning || lastThoughtSig) {
    yield {
      type: "reasoning.done",
      block: {
        type: "reasoning",
        text: fullReasoning,
        ...(lastThoughtSig ? { opaque: lastThoughtSig } : {}),
        provider: "google",
        model: options.model,
      },
    };
  }

  // Map stop reason
  let stopReason: StopReason = "end_turn";
  if (toolCallsEmitted.length > 0) {
    stopReason = "tool_use";
  } else if (finishReason === "MAX_TOKENS") {
    stopReason = "max_tokens";
  } else if (finishReason === "RECITATION" || finishReason === "BLOCKLIST") {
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
      provider: "google",
      model: options.model,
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
      ...(tc.signature ? { signature: tc.signature } : {}),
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
/** Gemini refused the prompt or response (SAFETY, PROHIBITED_CONTENT, blockReason). */
function geminiBlockedError(reason: string, detail?: string | undefined): RylowError {
  return createRylowError({
    code: ErrorCode.PROVIDER_REFUSAL,
    class: "provider",
    retryable: false,
    userMessage: `Gemini blocked this request (${reason}).${detail ? ` ${detail}` : ""}`,
    hint: "Rephrase the request or switch models with /model.",
    audience: "both",
    cause: { provider: "google", message: `blocked: ${reason}` },
  });
}

/**
 * True when a google.rpc.QuotaFailure detail names a per-day quota
 * (e.g. quotaId "GenerateRequestsPerDayPerProjectPerModel-FreeTier").
 */
function hasPerDayQuotaViolation(details: unknown[] | undefined): boolean {
  if (!Array.isArray(details)) return false;
  for (const d of details) {
    if (!d || typeof d !== "object") continue;
    const type = (d as { "@type"?: unknown })["@type"];
    if (typeof type !== "string" || !type.endsWith("google.rpc.QuotaFailure")) continue;
    const violations = (d as { violations?: unknown }).violations;
    if (!Array.isArray(violations)) continue;
    for (const v of violations) {
      const quotaId = (v as { quotaId?: unknown } | null)?.quotaId;
      if (typeof quotaId === "string" && quotaId.includes("PerDay")) return true;
    }
  }
  return false;
}

/** Documented placeholder that skips signature validation for calls Gemini did not make. */
export const SKIP_THOUGHT_SIGNATURE = "skip_thought_signature_validator";

/** Gemini 3 and later validate thought signatures on function calls. */
function requiresThoughtSignature(modelId: string): boolean {
  return /gemini-(3|4)/i.test(modelId);
}

/** Gemini-issued call ids; ids minted by Rylow (`call_<uuid>`) are never sent back. */
function isGeminiIssuedId(id: string | undefined): id is string {
  return typeof id === "string" && id.length > 0 && !id.startsWith("call_");
}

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
  // A per-minute limit clears on its own, so it is retried (honoring
  // RetryInfo.retryDelay). A per-day quota does not clear until the next day.
  if (gStatus === "RESOURCE_EXHAUSTED" || status === 429) {
    if (hasPerDayQuotaViolation(errObj?.details)) {
      return createRylowError({
        code: ErrorCode.PROVIDER_QUOTA,
        class: "budget",
        userMessage: "Daily free-tier quota exhausted for this model.",
        hint: "Wait for the daily reset, enable billing, or switch models with /model.",
        detail: message,
        retryable: false,
        cause: { status, message },
        eventId: generateEventId(),
      });
    }
    return createRylowError({
      code: ErrorCode.PROVIDER_QUOTA,
      class: "provider",
      userMessage: `Google Gemini quota/rate limit: ${message}`,
      retryable: true,
      cause: { status, message },
      eventId: generateEventId(),
    });
  }

  // 2. Authentication / Permission. A bad API key is a 400 INVALID_ARGUMENT / API_KEY_INVALID.
  const keyInvalid =
    /api key not valid|api_key_invalid/i.test(message) ||
    (Array.isArray(errObj?.details) &&
      errObj.details.some((d) => (d as { reason?: unknown } | null)?.reason === "API_KEY_INVALID"));
  if (
    keyInvalid ||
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

  // 3. Invalid argument / request (an over-long prompt is an overflow, not a bad request)
  if (
    (gStatus === "INVALID_ARGUMENT" || status === 400) &&
    /input token count|exceeds the maximum number of tokens|context window|too long/i.test(message)
  ) {
    return createRylowError({
      code: ErrorCode.CONTEXT_OVERFLOW,
      class: "context",
      userMessage: "Context window exceeded. Requires compaction.",
      detail: message,
      retryable: false,
      cause: { status, message },
      eventId: generateEventId(),
    });
  }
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
