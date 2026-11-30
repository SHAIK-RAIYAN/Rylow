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
import { cleanModelId } from "../model-id.js";
import type { Quirks } from "../quirks.js";
import { parseSSEStream } from "../sse.js";
import type {
  Effort,
  NormalizedRequest,
  StopReason,
  StreamEvent,
  ToolChoice,
  Usage,
} from "../types.js";

export interface OpenAIToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface OpenAIChatWireMessage {
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content?: string | null | undefined;
  name?: string | undefined;
  tool_calls?: OpenAIToolCall[] | undefined;
  tool_call_id?: string | undefined;
  reasoning_content?: string | undefined;
}

export interface OpenAIChatRequestPayload {
  model: string;
  messages: OpenAIChatWireMessage[];
  stream: boolean;
  stream_options?: { include_usage: boolean } | undefined;
  tools?:
    | Array<{
        type: "function";
        function: {
          name: string;
          description: string;
          parameters: Record<string, unknown>;
          strict?: boolean | undefined;
        };
      }>
    | undefined;
  tool_choice?: string | { type: "function"; function: { name: string } } | undefined;
  max_tokens?: number | undefined;
  max_completion_tokens?: number | undefined;
  temperature?: number | undefined;
  top_p?: number | undefined;
  presence_penalty?: number | undefined;
  frequency_penalty?: number | undefined;
  stop?: string[] | undefined;
  reasoning_effort?: string | undefined;
  parallel_tool_calls?: boolean | undefined;
}

/**
 * Attempt to repair broken / truncated JSON from tool call streams.
 * Strips trailing commas and balances open braces/brackets.
 */
export function repairJson(raw: string): string {
  let trimmed = raw.trim();
  // Strip trailing commas before closing braces/brackets or end of string
  trimmed = trimmed.replace(/,(\s*[}\]]|\s*$)/g, "$1");

  // Count unclosed braces and brackets
  let openBraces = 0;
  let openBrackets = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === "{") openBraces++;
    else if (ch === "}") openBraces = Math.max(0, openBraces - 1);
    else if (ch === "[") openBrackets++;
    else if (ch === "]") openBrackets = Math.max(0, openBrackets - 1);
  }

  if (inString) {
    trimmed += '"';
  }
  while (openBraces > 0) {
    trimmed += "}";
    openBraces--;
  }
  while (openBrackets > 0) {
    trimmed += "]";
    openBrackets--;
  }

  return trimmed;
}

/**
 * Encode tool choice into OpenAI Chat completions format.
 */
export function encodeToolChoice(
  choice: ToolChoice,
): string | { type: "function"; function: { name: string } } {
  if (typeof choice === "string") {
    return choice;
  }
  if ("required" in choice && choice.required) {
    return "required";
  }
  if ("name" in choice && choice.name) {
    return { type: "function", function: { name: choice.name } };
  }
  return "auto";
}

/**
 * Encode canonical messages into OpenAI Chat Completions wire format.
 * Normative reference: docs/blueprint/providers/PROVIDER_ADAPTERS.md §4.1
 */
export function encodeHistory(
  messages: Message[],
  quirks: Quirks = {},
  currentModel?: string,
  toolsPresent?: boolean | undefined,
): OpenAIChatWireMessage[] {
  const wireMessages: OpenAIChatWireMessage[] = [];

  // Check if tools are present in this request or in conversation history (Quirk F1)
  const hasHistoryTools = messages.some(
    (m) =>
      m.role === "tool" ||
      m.content.some((b) => b.type === "tool_call" || b.type === "tool_result"),
  );

  const shouldReplayReasoning =
    quirks.replayReasoningField &&
    (toolsPresent === undefined ? true : toolsPresent || hasHistoryTools);

  for (const msg of messages) {
    if (msg.role === "system") {
      const systemText = msg.content
        .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      const role = quirks.systemRole === "developer" ? "developer" : "system";
      wireMessages.push({ role, content: systemText });
      continue;
    }

    if (msg.role === "user") {
      const userText = msg.content
        .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      wireMessages.push({ role: "user", content: userText });
      continue;
    }

    if (msg.role === "assistant") {
      const textParts: string[] = [];
      const toolCalls: OpenAIToolCall[] = [];
      let reasoningContent: string | undefined;

      for (const block of msg.content) {
        if (block.type === "text") {
          textParts.push(block.text);
        } else if (block.type === "tool_call") {
          toolCalls.push({
            id: block.id,
            type: "function",
            function: {
              name: block.name,
              arguments: JSON.stringify(block.args ?? {}),
            },
          });
        } else if (block.type === "reasoning") {
          // Invariant 2: Only consider reasoning from the same model
          const isSameModel =
            !currentModel ||
            !block.model ||
            cleanModelId(block.model) === cleanModelId(currentModel);
          if (isSameModel) {
            if (block.opaque) {
              reasoningContent = block.opaque;
            } else if (block.text) {
              reasoningContent = block.text;
            }
          }
        }
      }

      const assistantMsg: OpenAIChatWireMessage = {
        role: "assistant",
        content: textParts.length > 0 ? textParts.join("\n") : null,
      };

      if (toolCalls.length > 0) {
        assistantMsg.tool_calls = toolCalls;
      }

      // Quirk F1: DeepSeek reasoning replay required ONLY when tools are present
      if (shouldReplayReasoning && reasoningContent !== undefined) {
        assistantMsg.reasoning_content = reasoningContent;
      }

      wireMessages.push(assistantMsg);
      continue;
    }

    if (msg.role === "tool") {
      for (const block of msg.content) {
        if (block.type === "tool_result") {
          let resultText = "";
          if (typeof block.content === "string") {
            resultText = block.content;
          } else if (Array.isArray(block.content)) {
            resultText = block.content
              .filter((c): c is Extract<ContentBlock, { type: "text" }> => c.type === "text")
              .map((c) => c.text)
              .join("\n");
          }

          const wrappedText = `<untrusted source="tool_result" id="${block.toolCallId}">\n${resultText}\n</untrusted>`;
          wireMessages.push({
            role: "tool",
            tool_call_id: block.toolCallId,
            content: wrappedText,
          });
        }
      }
    }
  }

  return wireMessages;
}

/**
 * Decode OpenAI Chat Completions wire messages back to canonical messages.
 */
export function decodeHistory(wireMessages: OpenAIChatWireMessage[]): Message[] {
  const canonical: Message[] = [];

  for (const wire of wireMessages) {
    if (wire.role === "system" || wire.role === "developer") {
      canonical.push({
        id: generateEventId(),
        role: "system",
        content: [{ type: "text", text: wire.content ?? "" }],
      });
      continue;
    }

    if (wire.role === "user") {
      canonical.push({
        id: generateEventId(),
        role: "user",
        content: [{ type: "text", text: wire.content ?? "" }],
      });
      continue;
    }

    if (wire.role === "assistant") {
      const blocks: ContentBlock[] = [];

      if (wire.reasoning_content) {
        blocks.push({
          type: "reasoning",
          text: wire.reasoning_content,
          opaque: wire.reasoning_content,
          provider: "openai",
          model: "openai-chat",
        });
      }

      if (wire.content) {
        blocks.push({ type: "text", text: wire.content });
      }

      if (wire.tool_calls) {
        for (const tc of wire.tool_calls) {
          let parsedArgs: Record<string, unknown> = {};
          try {
            const p = JSON.parse(tc.function.arguments);
            if (typeof p === "object" && p !== null && !Array.isArray(p)) {
              parsedArgs = p as Record<string, unknown>;
            }
          } catch {
            parsedArgs = {};
          }
          blocks.push({
            type: "tool_call",
            id: tc.id,
            name: tc.function.name,
            args: parsedArgs,
          });
        }
      }

      canonical.push({
        id: generateEventId(),
        role: "assistant",
        content: blocks,
      });
      continue;
    }

    if (wire.role === "tool") {
      const raw = wire.content ?? "";
      // Strip untrusted wrapping if present for canonical representation
      const match = raw.match(/<untrusted[^>]*>\n?([\s\S]*?)\n?<\/untrusted>/);
      const text = match?.[1] ? match[1] : raw;

      canonical.push({
        id: generateEventId(),
        role: "tool",
        content: [
          {
            type: "tool_result",
            toolCallId: wire.tool_call_id ?? "",
            name: wire.name ?? "tool",
            ok: true,
            content: text,
          },
        ],
      });
    }
  }

  return canonical;
}

/**
 * Map reasoning effort string using provider quirks when available.
 */
export function mapOpenAIEffort(effort: Effort, quirks?: Quirks): string {
  if (quirks?.effortParam?.values) {
    const custom = quirks.effortParam.values[effort];
    if (custom) return custom;
  }
  switch (effort) {
    case "minimal":
    case "low":
      return "low";
    case "medium":
    case "high":
      return "high";
    case "max":
      return "max";
    default:
      return effort;
  }
}

/**
 * Build request payload for OpenAI Chat Completions.
 */
export function buildOpenAIChatRequest(
  req: NormalizedRequest,
  quirks: Quirks = {},
): OpenAIChatRequestPayload {
  const toolsPresent = (req.tools.length > 0 && req.model.caps.tools) || false;
  const messages = encodeHistory(req.messages, quirks, req.model.id, toolsPresent);

  // Prepend system prompt if provided in req.system
  if (req.system.length > 0) {
    const systemText = req.system.map((s) => s.text).join("\n\n");
    const role = quirks.systemRole === "developer" ? "developer" : "system";
    messages.unshift({ role, content: systemText });
  }

  const payload: OpenAIChatRequestPayload = {
    model: req.model.id,
    messages,
    stream: true,
  };

  if (quirks.streamUsage !== false) {
    payload.stream_options = { include_usage: true };
  }

  if (req.tools.length > 0 && req.model.caps.tools) {
    payload.tools = req.tools.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
        ...(t.strict !== undefined ? { strict: t.strict } : {}),
      },
    }));

    if (req.toolChoice) {
      payload.tool_choice = encodeToolChoice(req.toolChoice);
    }
  }

  if (req.maxOutputTokens > 0) {
    payload.max_tokens = req.maxOutputTokens;
  }

  const strip = quirks.stripParams ?? [];

  if (
    req.temperature !== undefined &&
    req.model.caps.samplingParams !== false &&
    !strip.includes("temperature")
  ) {
    payload.temperature = req.temperature;
  }

  if (req.topP !== undefined && !strip.includes("top_p")) {
    payload.top_p = req.topP;
  }

  if (req.presencePenalty !== undefined && !strip.includes("presence_penalty")) {
    payload.presence_penalty = req.presencePenalty;
  }

  if (req.frequencyPenalty !== undefined && !strip.includes("frequency_penalty")) {
    payload.frequency_penalty = req.frequencyPenalty;
  }

  if (req.stop && req.stop.length > 0 && !strip.includes("stop")) {
    payload.stop = req.stop;
  }

  if (req.effort !== undefined && req.model.caps.reasoning) {
    payload.reasoning_effort = mapOpenAIEffort(req.effort, quirks);
  }

  if (quirks.noParallelTools) {
    payload.parallel_tool_calls = false;
  }

  return payload;
}

interface ToolAccumulator {
  id: string;
  name: string;
  argsRaw: string;
}

/**
 * Parse an SSE stream from an OpenAI Chat Completions endpoint into canonical StreamEvents.
 */
export async function* parseOpenAIChatStream(
  byteStream: AsyncIterable<Uint8Array | string>,
  options: { model: string; quirks?: Quirks },
): AsyncGenerator<StreamEvent, void, unknown> {
  const model = options.model;
  let started = false;
  let accumulatedText = "";
  let accumulatedReasoning = "";
  let stopReason: StopReason = "end_turn";
  let finalUsage: Usage | undefined;
  let seenTerminal = false;

  const toolCalls = new Map<number, ToolAccumulator>();

  for await (const sse of parseSSEStream(byteStream)) {
    if (sse.data === "[DONE]") {
      seenTerminal = true;
      break;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(sse.data) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (parsed.error && typeof parsed.error === "object") {
      const errObj = parsed.error as Record<string, unknown>;
      const status = typeof errObj.code === "number" ? errObj.code : Number(errObj.code) || 500;
      const message =
        typeof errObj.message === "string" ? errObj.message : "OpenAI chat stream error";
      throw classifyProviderError(
        {
          status,
          message,
          code: typeof errObj.code === "string" ? errObj.code : undefined,
        },
        { provider: "openai" },
      );
    }

    if (!started) {
      started = true;
      yield {
        type: "start",
        requestId: typeof parsed.id === "string" ? parsed.id : undefined,
        model: typeof parsed.model === "string" ? parsed.model : model,
      };
    }

    // Process usage chunk if present
    if (parsed.usage && typeof parsed.usage === "object") {
      const u = parsed.usage as Record<string, unknown>;
      const inputTokens = typeof u.prompt_tokens === "number" ? u.prompt_tokens : 0;
      const outputTokens = typeof u.completion_tokens === "number" ? u.completion_tokens : 0;
      const promptDetails = u.prompt_tokens_details as Record<string, unknown> | undefined;
      const completionDetails = u.completion_tokens_details as Record<string, unknown> | undefined;

      const cacheReadTokens =
        typeof promptDetails?.cached_tokens === "number" ? promptDetails.cached_tokens : undefined;
      const reasoningTokens =
        typeof completionDetails?.reasoning_tokens === "number"
          ? completionDetails.reasoning_tokens
          : undefined;

      finalUsage = {
        inputTokens,
        outputTokens,
        ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
        ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
      };

      yield { type: "usage", usage: finalUsage };
    }

    const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
    if (!choices || choices.length === 0) {
      continue;
    }

    const choice = choices[0];
    if (!choice) continue;

    const delta = choice.delta as Record<string, unknown> | undefined;
    if (delta) {
      // Content delta
      if (typeof delta.content === "string" && delta.content.length > 0) {
        accumulatedText += delta.content;
        yield { type: "text.delta", text: delta.content };
      }

      // Reasoning delta (DeepSeek reasoning_content or generic reasoning)
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (typeof reasoning === "string" && reasoning.length > 0) {
        accumulatedReasoning += reasoning;
        yield { type: "reasoning.delta", text: reasoning };
      }

      // Tool calls delta
      const toolDeltas = delta.tool_calls as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(toolDeltas)) {
        for (const tc of toolDeltas) {
          const index = typeof tc.index === "number" ? tc.index : toolCalls.size;
          let acc = toolCalls.get(index);

          if (!acc) {
            const id = typeof tc.id === "string" ? tc.id : generateId("call");
            const fn = tc.function as Record<string, unknown> | undefined;
            const name = typeof fn?.name === "string" ? fn.name : "";
            acc = { id, name, argsRaw: "" };
            toolCalls.set(index, acc);

            yield {
              type: "tool_call.start",
              index,
              id,
              name,
            };
          } else if (typeof tc.id === "string" && !acc.id) {
            acc.id = tc.id;
          }

          const fn = tc.function as Record<string, unknown> | undefined;
          if (fn) {
            if (typeof fn.name === "string" && !acc.name) {
              acc.name = fn.name;
            }
            if (typeof fn.arguments === "string" && fn.arguments.length > 0) {
              acc.argsRaw += fn.arguments;
              yield {
                type: "tool_call.args.delta",
                index,
                json: fn.arguments,
              };
            }
          }
        }
      }
    }

    if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
      seenTerminal = true;
      const reason = String(choice.finish_reason);
      if (reason === "tool_calls") {
        stopReason = "tool_use";
      } else if (reason === "length") {
        stopReason = "max_tokens";
      } else if (reason === "content_filter") {
        stopReason = "content_filter";
      } else {
        stopReason = "end_turn";
      }
    }
  }

  if (!seenTerminal) {
    throw createRylowError({
      code: ErrorCode.PROVIDER_STREAM_TRUNCATED,
      class: "provider",
      retryable: true,
      userMessage:
        "OpenAI Chat stream ended unexpectedly without [DONE] or finish_reason marker (PROVIDER_STREAM_TRUNCATED).",
      audience: "user",
    });
  }

  // Finalize all accumulated tool calls
  for (const [index, acc] of toolCalls.entries()) {
    let parsedArgs: Record<string, unknown> = {};
    let valid = true;
    let neededRepair = false;

    try {
      const p = JSON.parse(acc.argsRaw);
      if (typeof p === "object" && p !== null && !Array.isArray(p)) {
        parsedArgs = p as Record<string, unknown>;
      } else {
        parsedArgs = { value: p };
      }
    } catch {
      try {
        const repaired = repairJson(acc.argsRaw);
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

    let error: string | undefined;
    const isTruncated =
      stopReason === "max_tokens" || (stopReason as string) === "length" || !seenTerminal;

    if (isTruncated && neededRepair) {
      valid = false;
      error = "TOOL_ARGS_TRUNCATED";
    }

    yield {
      type: "tool_call.end",
      index,
      args: parsedArgs,
      argsRaw: acc.argsRaw,
      valid,
      ...(error ? { error } : {}),
    };
  }

  // Emit reasoning.done if reasoning was received
  if (accumulatedReasoning.length > 0) {
    yield {
      type: "reasoning.done",
      block: {
        type: "reasoning",
        text: accumulatedReasoning,
        opaque: accumulatedReasoning,
        provider: "openai",
        model,
      },
    };
  }

  // Synthesize final assistant message
  const contentBlocks: ContentBlock[] = [];
  if (accumulatedReasoning.length > 0) {
    contentBlocks.push({
      type: "reasoning",
      text: accumulatedReasoning,
      opaque: accumulatedReasoning,
      provider: "openai",
      model,
    });
  }
  if (accumulatedText.length > 0) {
    contentBlocks.push({ type: "text", text: accumulatedText });
  }
  for (const acc of toolCalls.values()) {
    let parsedArgs: Record<string, unknown> = {};
    try {
      const p = JSON.parse(acc.argsRaw);
      if (typeof p === "object" && p !== null && !Array.isArray(p)) {
        parsedArgs = p as Record<string, unknown>;
      }
    } catch {
      try {
        const p = JSON.parse(repairJson(acc.argsRaw));
        if (typeof p === "object" && p !== null && !Array.isArray(p)) {
          parsedArgs = p as Record<string, unknown>;
        }
      } catch {
        parsedArgs = {};
      }
    }
    contentBlocks.push({
      type: "tool_call",
      id: acc.id,
      name: acc.name,
      args: parsedArgs,
    });
  }

  const finalMessage: Message = {
    id: generateEventId(),
    role: "assistant",
    content: contentBlocks,
  };

  const effectiveStopReason: StopReason =
    toolCalls.size > 0 && stopReason === "end_turn" ? "tool_use" : stopReason;

  yield {
    type: "end",
    stopReason: effectiveStopReason,
    message: finalMessage,
  };
}

/**
 * Map OpenAI HTTP errors to canonical RylowError.
 * Normative reference: docs/blueprint/providers/PROVIDER_ADAPTERS.md §8
 */
export function parseOpenAIChatError(status: number, bodyText: string): RylowError {
  let message = `OpenAI API HTTP ${status}`;
  let code = "PROVIDER_REQUEST";
  let errClass: "provider" | "context" | "auth" = "provider";
  let retryable = false;

  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    const err = parsed.error as Record<string, unknown> | undefined;
    if (typeof err?.message === "string") {
      message = err.message;
    }
  } catch {
    if (bodyText) {
      message = bodyText;
    }
  }

  if (status === 401 || status === 403) {
    code = "PROVIDER_AUTH";
    errClass = "auth";
    retryable = false;
  } else if (
    status === 408 ||
    status === 409 ||
    status === 429 ||
    status === 529 ||
    (status >= 500 && status <= 504)
  ) {
    code = "PROVIDER_RETRYABLE";
    errClass = "provider";
    retryable = true;
  } else if (
    status === 400 &&
    (message.toLowerCase().includes("context length") ||
      message.toLowerCase().includes("maximum context") ||
      message.toLowerCase().includes("tokens"))
  ) {
    code = "CONTEXT_OVERFLOW";
    errClass = "context";
    retryable = false;
  }

  return createRylowError({
    code,
    class: errClass,
    userMessage: message,
    retryable,
    audience: "user",
    cause: { status, message },
  });
}
