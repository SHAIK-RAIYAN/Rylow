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
  ModelInfo,
  NormalizedRequest,
  StopReason,
  StreamEvent,
  ToolChoice,
  Usage,
} from "../types.js";
import { repairJson } from "./openai-chat.js";

export interface AnthropicCacheControl {
  type: "ephemeral";
}

export type AnthropicContentBlock =
  | {
      type: "text";
      text: string;
      cache_control?: AnthropicCacheControl | undefined;
    }
  | {
      type: "image";
      source: {
        type: "base64";
        media_type: string;
        data: string;
      };
    }
  | {
      type: "tool_use";
      id: string;
      name: string;
      input: Record<string, unknown>;
    }
  | {
      type: "tool_result";
      tool_use_id: string;
      content: string;
      is_error?: boolean | undefined;
      cache_control?: AnthropicCacheControl | undefined;
    }
  | {
      type: "thinking";
      thinking: string;
      signature: string;
    }
  | {
      type: "redacted_thinking";
      data: string;
    };

export interface AnthropicWireMessage {
  role: "user" | "assistant";
  content: string | AnthropicContentBlock[];
}

export interface AnthropicTool {
  name: string;
  description?: string | undefined;
  input_schema: Record<string, unknown>;
  cache_control?: AnthropicCacheControl | undefined;
}

export interface AnthropicRequestPayload {
  model: string;
  messages: AnthropicWireMessage[];
  system?:
    | Array<{ type: "text"; text: string; cache_control?: AnthropicCacheControl | undefined }>
    | undefined;
  max_tokens: number;
  stream: true;
  tools?: AnthropicTool[] | undefined;
  tool_choice?: { type: "auto" } | { type: "any" } | { type: "tool"; name: string } | undefined;
  output_config?:
    | {
        effort?: string | undefined;
      }
    | undefined;
  thinking?:
    | {
        type: "adaptive" | "enabled";
        display?: "summarized" | undefined;
      }
    | undefined;
  temperature?: number | undefined;
  stop_sequences?: string[] | undefined;
}

/**
 * Encodes canonical messages into Anthropic Messages API wire format.
 * Invariant: Anthropic strictly enforces alternating user/assistant turns.
 * Canonical tool messages become tool_result blocks in a user turn.
 * Consecutive turns of the same role are coalesced into a single turn with multiple blocks.
 * Preserved thinking blocks and signatures are passed back unchanged (F5).
 */
export function encodeAnthropicHistory(
  messages: Message[],
  _currentModel: ModelInfo,
  _quirks: Quirks = {},
): AnthropicWireMessage[] {
  const wireTurns: AnthropicWireMessage[] = [];

  for (const msg of messages) {
    if (msg.role === "system") {
      // System messages are handled in req.system, not in messages array
      continue;
    }

    if (msg.role === "user") {
      const blocks: AnthropicContentBlock[] = [];
      for (const b of msg.content) {
        if (b.type === "text") {
          const hasCacheHint = Boolean((b as { cacheHint?: boolean }).cacheHint);
          blocks.push({
            type: "text",
            text: b.text,
            ...(hasCacheHint ? { cache_control: { type: "ephemeral" } } : {}),
          });
        } else if (b.type === "image") {
          blocks.push({
            type: "image",
            source: {
              type: "base64",
              media_type: b.mimeType,
              data: b.data,
            },
          });
        }
      }

      if (blocks.length > 0) {
        // Coalesce if previous turn is also user
        const lastTurn = wireTurns[wireTurns.length - 1];
        if (lastTurn && lastTurn.role === "user") {
          if (Array.isArray(lastTurn.content)) {
            lastTurn.content.push(...blocks);
          } else {
            lastTurn.content = [{ type: "text", text: lastTurn.content }, ...blocks];
          }
        } else {
          wireTurns.push({ role: "user", content: blocks });
        }
      }
      continue;
    }

    if (msg.role === "assistant") {
      const blocks: AnthropicContentBlock[] = [];

      for (const b of msg.content) {
        if (b.type === "reasoning") {
          // Thinking block replay (F5): Thinking blocks must be passed back unchanged.
          // The API drops unbilled any block the current model cannot read.
          if (b.opaque || b.signature) {
            blocks.push({
              type: "thinking",
              thinking: b.text ?? "",
              signature: b.signature ?? b.opaque ?? "",
            });
          }
        } else if (b.type === "text") {
          blocks.push({
            type: "text",
            text: b.text,
          });
        } else if (b.type === "tool_call") {
          const parsedArgs =
            typeof b.args === "object" && b.args !== null && !Array.isArray(b.args)
              ? (b.args as Record<string, unknown>)
              : {};
          blocks.push({
            type: "tool_use",
            id: b.id,
            name: b.name,
            input: parsedArgs,
          });
        }
      }

      if (blocks.length > 0) {
        const lastTurn = wireTurns[wireTurns.length - 1];
        if (lastTurn && lastTurn.role === "assistant") {
          if (Array.isArray(lastTurn.content)) {
            lastTurn.content.push(...blocks);
          } else {
            lastTurn.content = [{ type: "text", text: lastTurn.content }, ...blocks];
          }
        } else {
          wireTurns.push({ role: "assistant", content: blocks });
        }
      }
      continue;
    }

    if (msg.role === "tool") {
      // In Anthropic, tool_result blocks are sent within a user turn
      const blocks: AnthropicContentBlock[] = [];

      for (const b of msg.content) {
        if (b.type === "tool_result") {
          let text = "";
          if (typeof b.content === "string") {
            text = b.content;
          } else if (Array.isArray(b.content)) {
            text = b.content
              .filter((c): c is Extract<ContentBlock, { type: "text" }> => c.type === "text")
              .map((c) => c.text)
              .join("\n");
          }

          const callId = b.toolCallId || "";
          const wrapped = `<untrusted source="tool_result" id="${callId}">\n${text}\n</untrusted>`;

          blocks.push({
            type: "tool_result",
            tool_use_id: callId,
            content: wrapped,
            is_error: !b.ok,
          });
        }
      }

      if (blocks.length > 0) {
        const lastTurn = wireTurns[wireTurns.length - 1];
        if (lastTurn && lastTurn.role === "user") {
          if (Array.isArray(lastTurn.content)) {
            lastTurn.content.push(...blocks);
          } else {
            lastTurn.content = [{ type: "text", text: lastTurn.content }, ...blocks];
          }
        } else {
          wireTurns.push({ role: "user", content: blocks });
        }
      }
    }
  }

  return wireTurns;
}

/**
 * Encodes tool choice for Anthropic Messages API.
 * Respects caps.forcedToolChoice === false (F5).
 */
export function encodeAnthropicToolChoice(
  choice: ToolChoice,
  forcedToolChoiceAllowed = true,
): { type: "auto" } | { type: "any" } | { type: "tool"; name: string } {
  if (typeof choice === "string") {
    return { type: "auto" };
  }
  if ("required" in choice && choice.required) {
    if (!forcedToolChoiceAllowed) {
      return { type: "auto" };
    }
    return { type: "any" };
  }
  if ("name" in choice && choice.name) {
    if (!forcedToolChoiceAllowed) {
      return { type: "auto" };
    }
    return { type: "tool", name: choice.name };
  }
  return { type: "auto" };
}

/**
 * Builds request payload for Anthropic Messages API.
 */
export function buildAnthropicRequest(
  req: NormalizedRequest,
  quirks: Quirks = {},
): AnthropicRequestPayload {
  const forcedToolChoice = req.model.caps.forcedToolChoice !== false;
  const messages = encodeAnthropicHistory(req.messages, req.model, quirks);

  const payload: AnthropicRequestPayload = {
    model: req.model.id,
    messages,
    max_tokens: req.maxOutputTokens > 0 ? req.maxOutputTokens : 4096,
    stream: true,
  };

  // 1. System prompt with caching markers (up to 4 cacheHint boundaries)
  if (req.system.length > 0) {
    payload.system = req.system.map((s) => ({
      type: "text",
      text: s.text,
      ...(s.cacheHint ? { cache_control: { type: "ephemeral" } } : {}),
    }));
  }

  // 2. Tools
  if (req.tools.length > 0 && req.model.caps.tools) {
    payload.tools = req.tools.map((t, idx) => {
      // Place cache breakpoint on the last tool per context engine spec
      const isLastTool = idx === req.tools.length - 1;
      return {
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
        ...(isLastTool ? { cache_control: { type: "ephemeral" } } : {}),
      };
    });

    if (req.toolChoice) {
      payload.tool_choice = encodeAnthropicToolChoice(req.toolChoice, forcedToolChoice);
    }
  }

  // 3. Thinking and Effort (F5)
  if (req.model.caps.reasoning) {
    payload.output_config = {
      effort: req.effort ?? "medium",
    };
  }

  // 4. Sampling params (F5: omitted on newer models where caps.samplingParams === false)
  if (req.temperature !== undefined && req.model.caps.samplingParams !== false) {
    payload.temperature = req.temperature;
  }

  return payload;
}

interface AnthropicToolAccumulator {
  id: string;
  name: string;
  jsonFragments: string;
  ended?: boolean | undefined;
  emittedEnd?: boolean | undefined;
  neededRepair?: boolean | undefined;
  args?: Record<string, unknown> | undefined;
  argsRaw?: string | undefined;
  valid?: boolean | undefined;
  error?: string | undefined;
}

/**
 * Parses an SSE stream from the Anthropic Messages API into canonical StreamEvents.
 */
export async function* parseAnthropicStream(
  byteStream: AsyncIterable<Uint8Array | string>,
  options: { model: string; quirks?: Quirks | undefined },
): AsyncGenerator<StreamEvent, void, unknown> {
  const model = options.model;
  let accumulatedText = "";
  let accumulatedThinking = "";
  let accumulatedSignature = "";
  let stopReason: StopReason = "end_turn";
  let finalUsage: Usage | undefined;
  let seenMessageStop = false;

  const toolCalls = new Map<number, AnthropicToolAccumulator>();
  const emittedBlocks: ContentBlock[] = [];

  for await (const sse of parseSSEStream(byteStream)) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(sse.data) as Record<string, unknown>;
    } catch {
      continue;
    }

    const eventType = typeof parsed.type === "string" ? parsed.type : (sse.event ?? "");

    // 1. message_start: start of stream with request ID and initial usage
    if (eventType === "message_start") {
      const msg = parsed.message as Record<string, unknown> | undefined;
      const msgId = typeof msg?.id === "string" ? msg.id : undefined;
      const msgModel = typeof msg?.model === "string" ? msg.model : model;

      yield {
        type: "start",
        requestId: msgId,
        model: msgModel,
      };

      const usageObj = msg?.usage as Record<string, unknown> | undefined;
      if (usageObj) {
        const inputTokens = typeof usageObj.input_tokens === "number" ? usageObj.input_tokens : 0;
        const cacheCreationTokens =
          typeof usageObj.cache_creation_input_tokens === "number"
            ? usageObj.cache_creation_input_tokens
            : undefined;
        const cacheReadTokens =
          typeof usageObj.cache_read_input_tokens === "number"
            ? usageObj.cache_read_input_tokens
            : undefined;

        finalUsage = {
          inputTokens,
          outputTokens: 0,
          ...(cacheCreationTokens !== undefined ? { cacheWriteTokens: cacheCreationTokens } : {}),
          ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
        };
      }
      continue;
    }

    // 2. content_block_start: start of text, thinking, or tool_use block
    if (eventType === "content_block_start") {
      const index = typeof parsed.index === "number" ? parsed.index : 0;
      const block = parsed.content_block as Record<string, unknown> | undefined;
      if (block) {
        const blockType = typeof block.type === "string" ? block.type : "text";

        if (blockType === "tool_use") {
          const callId = typeof block.id === "string" ? block.id : generateId("call");
          const name = typeof block.name === "string" ? block.name : "";
          toolCalls.set(index, {
            id: callId,
            name,
            jsonFragments: "",
          });

          yield {
            type: "tool_call.start",
            index,
            id: callId,
            name,
          };
        }
      }
      continue;
    }

    // 3. content_block_delta: deltas for text, thinking, signature, or tool input json
    if (eventType === "content_block_delta") {
      const index = typeof parsed.index === "number" ? parsed.index : 0;
      const delta = parsed.delta as Record<string, unknown> | undefined;
      if (delta) {
        const deltaType = typeof delta.type === "string" ? delta.type : "";

        if (deltaType === "text_delta") {
          const text = typeof delta.text === "string" ? delta.text : "";
          if (text) {
            accumulatedText += text;
            yield { type: "text.delta", text };
          }
        } else if (deltaType === "thinking_delta") {
          const thinking = typeof delta.thinking === "string" ? delta.thinking : "";
          if (thinking) {
            accumulatedThinking += thinking;
            yield { type: "reasoning.delta", text: thinking };
          }
        } else if (deltaType === "signature_delta") {
          const sig = typeof delta.signature === "string" ? delta.signature : "";
          if (sig) {
            accumulatedSignature += sig;
          }
        } else if (deltaType === "input_json_delta") {
          const partial = typeof delta.partial_json === "string" ? delta.partial_json : "";
          if (partial) {
            const tool = toolCalls.get(index);
            if (tool) {
              tool.jsonFragments += partial;
            }
            yield {
              type: "tool_call.args.delta",
              index,
              json: partial,
            };
          }
        }
      }
      continue;
    }

    // 4. content_block_stop: completion of active block
    if (eventType === "content_block_stop") {
      const index = typeof parsed.index === "number" ? parsed.index : 0;
      const tool = toolCalls.get(index);

      if (tool) {
        tool.ended = true;
        const rawArgs = tool.jsonFragments || "{}";
        tool.argsRaw = rawArgs;
        let parsedArgs: Record<string, unknown> = {};
        let valid = true;
        let neededRepair = false;

        try {
          const p = JSON.parse(rawArgs);
          if (typeof p === "object" && p !== null && !Array.isArray(p)) {
            parsedArgs = p as Record<string, unknown>;
          } else {
            parsedArgs = { value: p };
          }
        } catch {
          try {
            const repaired = repairJson(rawArgs);
            const p = JSON.parse(repaired);
            if (typeof p === "object" && p !== null && !Array.isArray(p)) {
              parsedArgs = p as Record<string, unknown>;
            } else {
              parsedArgs = { value: p };
            }
            neededRepair = true;
          } catch {
            parsedArgs = {};
            valid = false;
          }
        }

        tool.args = parsedArgs;
        tool.neededRepair = neededRepair;
        tool.valid = valid;

        if (!neededRepair && valid) {
          tool.emittedEnd = true;
          emittedBlocks.push({
            type: "tool_call",
            id: tool.id,
            name: tool.name,
            args: parsedArgs,
          });

          yield {
            type: "tool_call.end",
            index,
            args: parsedArgs,
            argsRaw: rawArgs,
            valid: true,
          };
        }
      } else if (accumulatedThinking) {
        const reasoningBlock: Extract<ContentBlock, { type: "reasoning" }> = {
          type: "reasoning",
          text: accumulatedThinking,
          opaque: accumulatedSignature,
          signature: accumulatedSignature,
          provider: "anthropic",
          model,
        };

        emittedBlocks.push(reasoningBlock);
        yield {
          type: "reasoning.done",
          block: reasoningBlock,
        };
      }
      continue;
    }

    // 5. message_delta: stop_reason and output token count
    if (eventType === "message_delta") {
      const delta = parsed.delta as Record<string, unknown> | undefined;
      const rawStop = typeof delta?.stop_reason === "string" ? delta.stop_reason : undefined;

      if (rawStop === "end_turn") {
        stopReason = "end_turn";
      } else if (rawStop === "tool_use") {
        stopReason = "tool_use";
      } else if (rawStop === "max_tokens") {
        stopReason = "max_tokens";
      } else if (rawStop === "refusal") {
        stopReason = "refusal";
      } else if (rawStop === "pause_turn") {
        stopReason = "pause";
      } else if (rawStop === "stop_sequence") {
        stopReason = "stop_sequence";
      }

      // Finalize any tool calls that were waiting on stop_reason or whose content_block_stop never arrived
      for (const [index, tool] of toolCalls.entries()) {
        if (!tool.emittedEnd) {
          const rawArgs = tool.jsonFragments || "{}";
          let parsedArgs: Record<string, unknown> = tool.args ?? {};
          let valid = tool.valid ?? true;
          let neededRepair = tool.neededRepair ?? false;

          if (tool.args === undefined) {
            try {
              const p = JSON.parse(rawArgs);
              if (typeof p === "object" && p !== null && !Array.isArray(p)) {
                parsedArgs = p as Record<string, unknown>;
              } else {
                parsedArgs = { value: p };
              }
            } catch {
              try {
                const repaired = repairJson(rawArgs);
                const p = JSON.parse(repaired);
                if (typeof p === "object" && p !== null && !Array.isArray(p)) {
                  parsedArgs = p as Record<string, unknown>;
                } else {
                  parsedArgs = { value: p };
                }
                neededRepair = true;
              } catch {
                parsedArgs = {};
                valid = false;
              }
            }
          }

          let error: string | undefined;
          const isTruncated =
            stopReason === "max_tokens" || (stopReason as string) === "length" || !tool.ended;

          if (isTruncated && neededRepair) {
            valid = false;
            error = "TOOL_ARGS_TRUNCATED";
          }

          tool.emittedEnd = true;
          tool.valid = valid;
          tool.args = parsedArgs;
          tool.error = error;

          emittedBlocks.push({
            type: "tool_call",
            id: tool.id,
            name: tool.name,
            args: parsedArgs,
          });

          yield {
            type: "tool_call.end",
            index,
            args: parsedArgs,
            argsRaw: rawArgs,
            valid,
            ...(error ? { error } : {}),
          };
        }
      }

      const usageObj = parsed.usage as Record<string, unknown> | undefined;
      if (usageObj) {
        const outputTokens =
          typeof usageObj.output_tokens === "number" ? usageObj.output_tokens : 0;
        finalUsage = {
          inputTokens: finalUsage?.inputTokens ?? 0,
          outputTokens,
          cacheReadTokens: finalUsage?.cacheReadTokens,
          cacheWriteTokens: finalUsage?.cacheWriteTokens,
        };
        yield { type: "usage", usage: finalUsage };
      }
      continue;
    }

    // 6. message_stop: stream completion
    if (eventType === "message_stop") {
      seenMessageStop = true;
      break;
    }

    // 7. error: stream-level failure
    if (eventType === "error") {
      const errObj = (parsed.error as Record<string, unknown> | undefined) ?? {};
      const message =
        typeof errObj.message === "string" ? errObj.message : "Anthropic stream error";
      const errType = typeof errObj.type === "string" ? errObj.type : "";
      const status =
        errType === "overloaded_error"
          ? 529
          : errType === "rate_limit_error"
            ? 429
            : errType === "invalid_request_error"
              ? 400
              : 500;
      throw classifyProviderError(
        {
          status,
          message: `${errType ? `${errType}: ` : ""}${message}`,
        },
        { provider: "anthropic" },
      );
    }
  }

  // Finalize any tool calls that were never closed before stream end
  for (const [index, tool] of toolCalls.entries()) {
    if (!tool.emittedEnd) {
      const rawArgs = tool.jsonFragments || "{}";
      let parsedArgs: Record<string, unknown> = tool.args ?? {};
      let valid = tool.valid ?? true;
      let neededRepair = tool.neededRepair ?? false;

      if (tool.args === undefined) {
        try {
          const p = JSON.parse(rawArgs);
          if (typeof p === "object" && p !== null && !Array.isArray(p)) {
            parsedArgs = p as Record<string, unknown>;
          } else {
            parsedArgs = { value: p };
          }
        } catch {
          try {
            const repaired = repairJson(rawArgs);
            const p = JSON.parse(repaired);
            if (typeof p === "object" && p !== null && !Array.isArray(p)) {
              parsedArgs = p as Record<string, unknown>;
            } else {
              parsedArgs = { value: p };
            }
            neededRepair = true;
          } catch {
            parsedArgs = {};
            valid = false;
          }
        }
      }

      let error: string | undefined;
      const isTruncated =
        stopReason === "max_tokens" ||
        (stopReason as string) === "length" ||
        !tool.ended ||
        !seenMessageStop;

      if (isTruncated && neededRepair) {
        valid = false;
        error = "TOOL_ARGS_TRUNCATED";
      }

      tool.emittedEnd = true;
      tool.valid = valid;
      tool.args = parsedArgs;
      tool.error = error;

      emittedBlocks.push({
        type: "tool_call",
        id: tool.id,
        name: tool.name,
        args: parsedArgs,
      });

      yield {
        type: "tool_call.end",
        index,
        args: parsedArgs,
        argsRaw: rawArgs,
        valid,
        ...(error ? { error } : {}),
      };
    }
  }

  if (!seenMessageStop) {
    throw createRylowError({
      code: ErrorCode.PROVIDER_STREAM_TRUNCATED,
      class: "provider",
      retryable: true,
      userMessage:
        "Anthropic stream ended unexpectedly without message_stop marker (PROVIDER_STREAM_TRUNCATED).",
      audience: "user",
    });
  }

  // Final message assembly
  const finalBlocks: ContentBlock[] = [];
  if (accumulatedText) {
    finalBlocks.push({ type: "text", text: accumulatedText });
  }
  for (const b of emittedBlocks) {
    const alreadyPresent = finalBlocks.some((existing) => {
      if (existing.type !== b.type) return false;
      if (existing.type === "tool_call" && b.type === "tool_call") {
        return existing.id === b.id;
      }
      return false;
    });
    if (!alreadyPresent) {
      finalBlocks.push(b);
    }
  }

  const finalMessage: Message = {
    id: generateEventId(),
    role: "assistant",
    content: finalBlocks,
  };

  yield {
    type: "end",
    stopReason,
    message: finalMessage,
  };
}

/**
 * Parses HTTP error from Anthropic Messages API into a structured RylowError.
 */
export function parseAnthropicError(
  res: { status: number; statusText: string },
  bodyText: string,
): RylowError {
  let message = bodyText;
  let codeStr: string | undefined;

  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    const errorObj = parsed.error as Record<string, unknown> | undefined;
    if (errorObj) {
      if (typeof errorObj.message === "string") {
        message = errorObj.message;
      }
      if (typeof errorObj.type === "string") {
        codeStr = errorObj.type;
      }
    }
  } catch {
    message = bodyText || res.statusText || `HTTP ${res.status}`;
  }

  return classifyProviderError({
    status: res.status,
    message,
    code: codeStr,
  });
}
