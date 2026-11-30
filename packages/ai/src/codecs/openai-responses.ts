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
  ModelInfo,
  NormalizedRequest,
  StopReason,
  StreamEvent,
  ToolChoice,
  Usage,
} from "../types.js";
import { repairJson } from "./openai-chat.js";

export type ResponsesInputItem =
  | {
      type: "message";
      role: "system" | "developer" | "user" | "assistant";
      content: string;
    }
  | {
      type: "function_call";
      call_id: string;
      name: string;
      arguments: string;
    }
  | {
      type: "function_call_output";
      call_id: string;
      output: string;
    }
  | {
      type: "reasoning";
      encrypted_content?: string | undefined;
      summary?: string | undefined;
    }
  | {
      type: "compaction_item";
      opaque: string;
    };

export interface ResponsesToolDefinition {
  type: "function";
  name: string;
  description?: string | undefined;
  parameters: Record<string, unknown>;
  strict?: boolean | undefined;
}

export interface OpenAIResponsesRequestPayload {
  model: string;
  input: ResponsesInputItem[];
  stream: boolean;
  store: false;
  tools?: ResponsesToolDefinition[] | undefined;
  tool_choice?: "auto" | "none" | "required" | { type: "function"; name: string } | undefined;
  temperature?: number | undefined;
  top_p?: number | undefined;
  presence_penalty?: number | undefined;
  frequency_penalty?: number | undefined;
  stop?: string[] | undefined;
  max_output_tokens?: number | undefined;
  reasoning?:
    | {
        effort?: string | undefined;
        summary?: "auto" | "none" | undefined;
      }
    | undefined;
  include?: string[] | undefined;
  context_management?:
    | {
        compact_threshold?: number | undefined;
      }
    | undefined;
}

/**
 * Encode tool choice into OpenAI Responses API format.
 */
export function encodeResponsesToolChoice(
  choice: ToolChoice,
): "auto" | "none" | "required" | { type: "function"; name: string } {
  if (typeof choice === "string") {
    if (choice === "auto" || choice === "none") {
      return choice;
    }
    return "auto";
  }
  if ("required" in choice && choice.required) {
    return "required";
  }
  if ("name" in choice && choice.name) {
    return { type: "function", name: choice.name };
  }
  return "auto";
}

/**
 * Encodes canonical messages into OpenAI Responses API input items.
 * Enforces Invariant 2: reasoning and compaction_item blocks are only replayed
 * to the exact same model. Foreign reasoning is dropped to avoid schema errors.
 * Enforces Invariant 3: tool results are wrapped in <untrusted> tags.
 */
export function encodeResponsesHistory(
  messages: Message[],
  currentModel: ModelInfo,
  quirks: Quirks = {},
): ResponsesInputItem[] {
  const items: ResponsesInputItem[] = [];

  for (const msg of messages) {
    if (msg.role === "system") {
      const text = msg.content
        .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      const role = quirks.systemRole === "developer" ? "developer" : "system";
      items.push({ type: "message", role, content: text });
      continue;
    }

    if (msg.role === "user") {
      const text = msg.content
        .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      items.push({ type: "message", role: "user", content: text });
      continue;
    }

    if (msg.role === "assistant") {
      for (const block of msg.content) {
        if (block.type === "reasoning") {
          // Replay encrypted reasoning ONLY to the exact same model
          const isSameModel =
            !block.model || cleanModelId(block.model) === cleanModelId(currentModel.id);
          const kind = (block as { kind?: string }).kind;
          const isCompatibleKind =
            kind === undefined || kind === "openai-encrypted" || kind === "xai-encrypted";

          if (isSameModel && isCompatibleKind && block.opaque) {
            items.push({
              type: "reasoning",
              encrypted_content: block.opaque,
              summary: block.text,
            });
          }
          // Note: If from another model/provider, foreign reasoning is dropped per Invariant 2.
        } else if (block.type === "text") {
          items.push({
            type: "message",
            role: "assistant",
            content: block.text,
          });
        } else if (block.type === "tool_call") {
          const argsStr =
            typeof block.args === "string" ? block.args : JSON.stringify(block.args ?? {});
          items.push({
            type: "function_call",
            call_id: block.id,
            name: block.name,
            arguments: argsStr,
          });
        } else if ((block as { type: string }).type === "compaction_item") {
          const cBlock = block as { model?: string; opaque?: string };
          // Compaction item pass-through only for same model
          const isSameModel =
            !cBlock.model || cleanModelId(cBlock.model) === cleanModelId(currentModel.id);
          if (isSameModel && cBlock.opaque) {
            items.push({
              type: "compaction_item",
              opaque: cBlock.opaque,
            });
          }
        }
      }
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

          const callId = block.toolCallId || "";
          const wrappedText = `<untrusted source="tool_result" id="${callId}">\n${resultText}\n</untrusted>`;
          items.push({
            type: "function_call_output",
            call_id: callId,
            output: wrappedText,
          });
        }
      }
    }
  }

  return items;
}

/**
 * Decodes OpenAI Responses input items back into canonical messages.
 */
export function decodeResponsesHistory(
  items: ResponsesInputItem[],
  modelInfo?: { provider: string; model: string },
): Message[] {
  const canonical: Message[] = [];
  const provider = modelInfo?.provider ?? "openai";
  const model = modelInfo?.model ?? "responses";

  for (const item of items) {
    if (item.type === "message") {
      canonical.push({
        id: generateEventId(),
        role: item.role === "developer" ? "system" : item.role,
        content: [{ type: "text", text: item.content }],
      });
      continue;
    }

    if (item.type === "function_call") {
      let parsedArgs: Record<string, unknown> = {};
      try {
        const p = JSON.parse(item.arguments);
        if (typeof p === "object" && p !== null && !Array.isArray(p)) {
          parsedArgs = p as Record<string, unknown>;
        }
      } catch {
        parsedArgs = {};
      }

      canonical.push({
        id: generateEventId(),
        role: "assistant",
        content: [
          {
            type: "tool_call",
            id: item.call_id,
            name: item.name,
            args: parsedArgs,
          },
        ],
      });
      continue;
    }

    if (item.type === "function_call_output") {
      const raw = item.output;
      const match = raw.match(/<untrusted[^>]*>\n?([\s\S]*?)\n?<\/untrusted>/);
      const text = match?.[1] ? match[1] : raw;

      canonical.push({
        id: generateEventId(),
        role: "tool",
        content: [
          {
            type: "tool_result",
            toolCallId: item.call_id,
            name: "tool",
            ok: true,
            content: text,
          },
        ],
      });
      continue;
    }

    if (item.type === "reasoning") {
      canonical.push({
        id: generateEventId(),
        role: "assistant",
        content: [
          {
            type: "reasoning",
            text: item.summary,
            opaque: item.encrypted_content,
            provider,
            model,
          },
        ],
      });
      continue;
    }

    if (item.type === "compaction_item") {
      canonical.push({
        id: generateEventId(),
        role: "assistant",
        content: [
          {
            type: "reasoning",
            text: "[compaction_item]",
            opaque: item.opaque,
            provider,
            model,
          },
        ],
      });
    }
  }

  return canonical;
}

/**
 * Builds request payload for OpenAI Responses API.
 */
export function buildOpenAIResponsesRequest(
  req: NormalizedRequest,
  quirks: Quirks = {},
): OpenAIResponsesRequestPayload {
  const stripped = new Set(quirks.stripParams ?? []);

  const historyItems = encodeResponsesHistory(req.messages, req.model, quirks);
  const inputItems: ResponsesInputItem[] = [];

  // Prepend system prompts as system message items
  if (req.system.length > 0) {
    const systemText = req.system.map((s) => s.text).join("\n\n");
    const role = quirks.systemRole === "developer" ? "developer" : "system";
    inputItems.push({ type: "message", role, content: systemText });
  }

  inputItems.push(...historyItems);

  const payload: OpenAIResponsesRequestPayload = {
    model: req.model.id,
    input: inputItems,
    stream: true,
    store: false, // Stateless; zero-retention friendly (F4)
  };

  if (req.tools.length > 0 && req.model.caps.tools) {
    payload.tools = req.tools.map((t) => ({
      type: "function",
      name: t.name,
      description: t.description,
      parameters: t.inputSchema,
      ...(t.strict !== undefined ? { strict: t.strict } : {}),
    }));

    if (req.toolChoice) {
      payload.tool_choice = encodeResponsesToolChoice(req.toolChoice);
    }
  }

  if (req.maxOutputTokens > 0) {
    payload.max_output_tokens = req.maxOutputTokens;
  }

  if (
    req.temperature !== undefined &&
    req.model.caps.samplingParams !== false &&
    !stripped.has("temperature")
  ) {
    payload.temperature = req.temperature;
  }

  if (req.topP !== undefined && !stripped.has("top_p")) {
    payload.top_p = req.topP;
  }

  if (req.presencePenalty !== undefined && !stripped.has("presence_penalty")) {
    payload.presence_penalty = req.presencePenalty;
  }

  if (req.frequencyPenalty !== undefined && !stripped.has("frequency_penalty")) {
    payload.frequency_penalty = req.frequencyPenalty;
  }

  if (req.stop && req.stop.length > 0 && !stripped.has("stop")) {
    payload.stop = req.stop;
  }

  // Reasoning configuration and include parameter
  if (req.model.caps.reasoning) {
    payload.include = ["reasoning.encrypted_content"];
    const rawEffort = req.effort ?? "medium";
    const mappedEffort = quirks.effortParam?.values?.[rawEffort] ?? rawEffort;
    payload.reasoning = {
      effort: mappedEffort,
      summary: "auto",
    };
  }

  // Provider compaction threshold (F4)
  if (req.providerOptions?.compactThreshold !== undefined) {
    payload.context_management = {
      compact_threshold: req.providerOptions.compactThreshold as number,
    };
  }

  return payload;
}

interface ItemAccumulator {
  id: string;
  type: string;
  callId?: string | undefined;
  name?: string | undefined;
  argumentsRaw: string;
  summaryText: string;
  encryptedContent?: string | undefined;
  ended?: boolean | undefined;
  emittedEnd?: boolean | undefined;
  neededRepair?: boolean | undefined;
  valid?: boolean | undefined;
  args?: Record<string, unknown> | undefined;
  error?: string | undefined;
}

/**
 * Parses an SSE stream from the OpenAI Responses API into canonical StreamEvents.
 */
export async function* parseOpenAIResponsesStream(
  byteStream: AsyncIterable<Uint8Array | string>,
  options: { model: string; provider?: string | undefined; quirks?: Quirks | undefined },
): AsyncGenerator<StreamEvent, void, unknown> {
  const model = options.model;
  const provider = options.provider ?? "openai";
  let started = false;
  let accumulatedText = "";
  let stopReason: StopReason = "end_turn";
  let finalUsage: Usage | undefined;
  let seenTerminal = false;

  const outputItems = new Map<number, ItemAccumulator>();
  const emittedBlocks: ContentBlock[] = [];

  for await (const sse of parseSSEStream(byteStream)) {
    if (sse.data === "[DONE]") {
      break;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(sse.data) as Record<string, unknown>;
    } catch {
      continue;
    }

    const eventType = typeof parsed.type === "string" ? parsed.type : (sse.event ?? "");

    if (!started) {
      started = true;
      const respObj = parsed.response as Record<string, unknown> | undefined;
      const respId =
        typeof respObj?.id === "string"
          ? respObj.id
          : typeof parsed.id === "string"
            ? parsed.id
            : undefined;
      yield {
        type: "start",
        requestId: respId,
        model: typeof respObj?.model === "string" ? respObj.model : model,
      };
    }

    // 1. Output text delta: response.output_text.delta
    if (eventType === "response.output_text.delta") {
      const delta = typeof parsed.delta === "string" ? parsed.delta : "";
      if (delta) {
        accumulatedText += delta;
        yield { type: "text.delta", text: delta };
      }
      continue;
    }

    // 2. Reasoning delta: response.reasoning_summary_text.delta (OpenAI) or response.reasoning_text.delta (xAI)
    if (
      eventType === "response.reasoning_summary_text.delta" ||
      eventType === "response.reasoning_text.delta"
    ) {
      const delta = typeof parsed.delta === "string" ? parsed.delta : "";
      if (delta) {
        const outputIndex = typeof parsed.output_index === "number" ? parsed.output_index : 0;
        const item = outputItems.get(outputIndex);
        if (item) {
          item.summaryText += delta;
        }
        yield { type: "reasoning.delta", text: delta };
      }
      continue;
    }

    // 3. Output item added: response.output_item.added
    if (eventType === "response.output_item.added") {
      const outputIndex = typeof parsed.output_index === "number" ? parsed.output_index : 0;
      const item = parsed.item as Record<string, unknown> | undefined;
      if (item) {
        const itemType = typeof item.type === "string" ? item.type : "message";
        const itemId = typeof item.id === "string" ? item.id : generateId("item");
        const callId = typeof item.call_id === "string" ? item.call_id : itemId;
        const name = typeof item.name === "string" ? item.name : "";

        outputItems.set(outputIndex, {
          id: itemId,
          type: itemType,
          callId,
          name,
          argumentsRaw: typeof item.arguments === "string" ? item.arguments : "",
          summaryText: typeof item.summary === "string" ? item.summary : "",
          encryptedContent:
            typeof item.encrypted_content === "string" ? item.encrypted_content : undefined,
        });

        if (itemType === "function_call") {
          yield {
            type: "tool_call.start",
            index: outputIndex,
            id: callId,
            name,
          };
        }
      }
      continue;
    }

    // 4. Function call arguments delta: response.function_call_arguments.delta
    if (eventType === "response.function_call_arguments.delta") {
      const outputIndex = typeof parsed.output_index === "number" ? parsed.output_index : 0;
      const delta = typeof parsed.delta === "string" ? parsed.delta : "";
      if (delta) {
        const item = outputItems.get(outputIndex);
        if (item) {
          item.argumentsRaw += delta;
        }
        yield {
          type: "tool_call.args.delta",
          index: outputIndex,
          json: delta,
        };
      }
      continue;
    }

    // 5. Output item done: response.output_item.done
    if (eventType === "response.output_item.done") {
      const outputIndex = typeof parsed.output_index === "number" ? parsed.output_index : 0;
      const item = (parsed.item as Record<string, unknown> | undefined) ?? {};
      const itemType = typeof item.type === "string" ? item.type : "message";
      const acc = outputItems.get(outputIndex);

      if (itemType === "function_call" || acc?.type === "function_call") {
        const callId = (typeof item.call_id === "string" ? item.call_id : acc?.callId) || "";
        const name = (typeof item.name === "string" ? item.name : acc?.name) || "";
        const rawArgs =
          (typeof item.arguments === "string" ? item.arguments : acc?.argumentsRaw) || "{}";

        if (acc) {
          acc.ended = true;
          acc.callId = callId;
          acc.name = name;
          acc.argumentsRaw = rawArgs;
        }

        let parsedArgs: Record<string, unknown> = {};
        let valid = true;
        let neededRepair = false;

        try {
          const parsed = JSON.parse(rawArgs);
          if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
            parsedArgs = parsed as Record<string, unknown>;
          } else {
            parsedArgs = { value: parsed };
          }
        } catch {
          try {
            const repaired = repairJson(rawArgs);
            const parsed = JSON.parse(repaired);
            if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
              parsedArgs = parsed as Record<string, unknown>;
            } else {
              parsedArgs = { value: parsed };
            }
            neededRepair = true;
          } catch {
            parsedArgs = {};
            valid = false;
          }
        }

        if (acc) {
          acc.args = parsedArgs;
          acc.neededRepair = neededRepair;
          acc.valid = valid;
        }

        if (!neededRepair && valid) {
          if (acc) acc.emittedEnd = true;
          emittedBlocks.push({
            type: "tool_call",
            id: callId,
            name,
            args: parsedArgs,
          });

          yield {
            type: "tool_call.end",
            index: outputIndex,
            args: parsedArgs,
            argsRaw: rawArgs,
            valid: true,
          };
        }
      } else if (itemType === "reasoning" || acc?.type === "reasoning") {
        const encryptedContent =
          (typeof item.encrypted_content === "string"
            ? item.encrypted_content
            : acc?.encryptedContent) || undefined;
        const summaryText =
          (typeof item.summary === "string" ? item.summary : acc?.summaryText) || undefined;

        const reasoningBlock: Extract<ContentBlock, { type: "reasoning" }> = {
          type: "reasoning",
          text: summaryText,
          opaque: encryptedContent,
          provider,
          model,
        };

        emittedBlocks.push(reasoningBlock);
        yield {
          type: "reasoning.done",
          block: reasoningBlock,
        };
      } else if (itemType === "compaction_item" || acc?.type === "compaction_item") {
        const opaque = typeof item.opaque === "string" ? item.opaque : "";
        yield {
          type: "compaction",
          block: {
            type: "compaction_item",
            provider,
            model,
            opaque,
          },
        };
      }
      continue;
    }

    // 6. Response completed: response.completed or response.incomplete
    if (eventType === "response.completed" || eventType === "response.incomplete") {
      seenTerminal = true;
      const resp = parsed.response as Record<string, unknown> | undefined;
      if (resp) {
        const usageObj = resp.usage as Record<string, unknown> | undefined;
        if (usageObj) {
          const inputTokens = typeof usageObj.input_tokens === "number" ? usageObj.input_tokens : 0;
          const outputTokens =
            typeof usageObj.output_tokens === "number" ? usageObj.output_tokens : 0;
          const inDetails = usageObj.input_token_details as Record<string, unknown> | undefined;
          const outDetails = usageObj.output_token_details as Record<string, unknown> | undefined;

          const cacheReadTokens =
            typeof inDetails?.cached_tokens === "number" ? inDetails.cached_tokens : undefined;
          const reasoningTokens =
            typeof outDetails?.reasoning_tokens === "number"
              ? outDetails.reasoning_tokens
              : undefined;

          finalUsage = {
            inputTokens,
            outputTokens,
            ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
            ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
          };

          yield { type: "usage", usage: finalUsage };
        }

        const status = typeof resp.status === "string" ? resp.status : "completed";
        const incompleteDetails = resp.incomplete_details as Record<string, unknown> | undefined;
        if (incompleteDetails?.reason === "max_output_tokens") {
          stopReason = "max_tokens";
        } else if (status === "completed") {
          stopReason = emittedBlocks.some((b) => b.type === "tool_call") ? "tool_use" : "end_turn";
        } else if (status === "max_tokens") {
          stopReason = "max_tokens";
        } else if (status === "content_filter") {
          stopReason = "content_filter";
        }

        // Finalize any tool calls that were waiting on stopReason or unclosed
        for (const [outputIndex, itemAcc] of outputItems.entries()) {
          if (itemAcc.type === "function_call" && !itemAcc.emittedEnd) {
            const rawArgs = itemAcc.argumentsRaw || "{}";
            let parsedArgs: Record<string, unknown> = itemAcc.args ?? {};
            let valid = itemAcc.valid ?? true;
            let neededRepair = itemAcc.neededRepair ?? false;

            if (itemAcc.args === undefined) {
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
              stopReason === "max_tokens" || (stopReason as string) === "length" || !itemAcc.ended;

            if (isTruncated && neededRepair) {
              valid = false;
              error = "TOOL_ARGS_TRUNCATED";
            }

            itemAcc.emittedEnd = true;
            itemAcc.valid = valid;
            itemAcc.args = parsedArgs;
            itemAcc.error = error;

            emittedBlocks.push({
              type: "tool_call",
              id: itemAcc.callId ?? "",
              name: itemAcc.name ?? "",
              args: parsedArgs,
            });

            yield {
              type: "tool_call.end",
              index: outputIndex,
              args: parsedArgs,
              argsRaw: rawArgs,
              valid,
              ...(error ? { error } : {}),
            };
          }
        }
      }
      break;
    }

    // 7. Response failed: response.failed or error
    if (eventType === "response.failed" || eventType === "error") {
      const resp = parsed.response as Record<string, unknown> | undefined;
      const errObj =
        (resp?.error as Record<string, unknown> | undefined) ||
        (parsed.error as Record<string, unknown> | undefined) ||
        {};
      const message =
        typeof errObj.message === "string"
          ? errObj.message
          : typeof parsed.message === "string"
            ? parsed.message
            : "Responses API stream failed";
      const code = typeof errObj.code === "string" ? errObj.code : undefined;

      throw classifyProviderError(
        {
          status: code === "rate_limit_exceeded" ? 429 : 500,
          message,
          code,
        },
        { provider: "openai" },
      );
    }
  }

  // Finalize any tool calls that were never closed before stream end
  for (const [outputIndex, itemAcc] of outputItems.entries()) {
    if (itemAcc.type === "function_call" && !itemAcc.emittedEnd) {
      const rawArgs = itemAcc.argumentsRaw || "{}";
      let parsedArgs: Record<string, unknown> = itemAcc.args ?? {};
      let valid = itemAcc.valid ?? true;
      let neededRepair = itemAcc.neededRepair ?? false;

      if (itemAcc.args === undefined) {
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
        !itemAcc.ended ||
        !seenTerminal;

      if (isTruncated && neededRepair) {
        valid = false;
        error = "TOOL_ARGS_TRUNCATED";
      }

      itemAcc.emittedEnd = true;
      itemAcc.valid = valid;
      itemAcc.args = parsedArgs;
      itemAcc.error = error;

      emittedBlocks.push({
        type: "tool_call",
        id: itemAcc.callId ?? "",
        name: itemAcc.name ?? "",
        args: parsedArgs,
      });

      yield {
        type: "tool_call.end",
        index: outputIndex,
        args: parsedArgs,
        argsRaw: rawArgs,
        valid,
        ...(error ? { error } : {}),
      };
    }
  }

  if (!seenTerminal) {
    throw createRylowError({
      code: ErrorCode.PROVIDER_STREAM_TRUNCATED,
      class: "provider",
      retryable: true,
      userMessage:
        "OpenAI Responses stream ended unexpectedly without completion marker (PROVIDER_STREAM_TRUNCATED).",
      audience: "user",
    });
  }

  // Construct final canonical assistant message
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
 * Parses HTTP error from OpenAI Responses API into a structured RylowError.
 */
export function parseOpenAIResponsesError(
  res: { status: number; statusText: string; headers?: Headers },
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
      if (typeof errorObj.code === "string") {
        codeStr = errorObj.code;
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
