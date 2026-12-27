import {
  type ContentBlock,
  generateEventId,
  generateId,
  type Message,
  type RylowError,
} from "@rylow/protocol";
import { catalogEffortValue } from "../effort.js";
import {
  classifyProviderError,
  streamErrorStatus,
  streamTruncatedError,
} from "../error-taxonomy.js";
import { sameModelId } from "../model-id.js";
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
import { unwrapUntrustedToolResult, wrapUntrustedToolResult } from "../untrusted.js";
import { parseToolArgs } from "./openai-chat.js";

export type ResponsesInputPart =
  | { type: "input_text"; text: string }
  | { type: "input_image"; image_url: string };

export type ResponsesInputItem =
  | {
      type: "message";
      role: "system" | "developer" | "user" | "assistant";
      content: string | Array<ResponsesInputPart>;
      /** Assistant messages on GPT-5.4+: commentary or final_answer. */
      phase?: string | undefined;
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
      id?: string | undefined;
      encrypted_content?: string | undefined;
      summary: Array<{ type: "summary_text"; text: string }>;
    }
  | {
      type: "compaction";
      encrypted_content: string;
    };

/**
 * A replayable Responses reasoning item needs its original item id next to
 * the encrypted content. Both travel in the canonical block's `opaque` field
 * as JSON; a bare string is legacy (encrypted content only, no id).
 */
export function packReasoningOpaque(id: string | undefined, encrypted: string): string {
  return id ? JSON.stringify({ id, encrypted_content: encrypted }) : encrypted;
}

export function unpackReasoningOpaque(opaque: string): {
  id?: string | undefined;
  encrypted: string;
} {
  if (opaque.startsWith("{")) {
    try {
      const o = JSON.parse(opaque) as { id?: unknown; encrypted_content?: unknown };
      if (typeof o.encrypted_content === "string") {
        return {
          id: typeof o.id === "string" ? o.id : undefined,
          encrypted: o.encrypted_content,
        };
      }
    } catch {
      // Not packed: fall through to the legacy form.
    }
  }
  return { encrypted: opaque };
}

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
  max_output_tokens?: number | undefined;
  reasoning?:
    | {
        effort?: string | undefined;
        summary?: "auto" | "none" | undefined;
      }
    | undefined;
  include?: string[] | undefined;
  /** Stable per session so requests of one session share the prefix cache (OpenAI only). */
  prompt_cache_key?: string | undefined;
  text?:
    | {
        format: {
          type: "json_schema";
          name: string;
          schema: Record<string, unknown>;
          strict: boolean;
        };
      }
    | undefined;
  context_management?:
    | Array<{ type: "compaction"; compact_threshold?: number | undefined }>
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
      const images = msg.content.filter(
        (b): b is Extract<ContentBlock, { type: "image" }> => b.type === "image",
      );
      if (images.length > 0 && currentModel.caps.vision) {
        items.push({
          type: "message",
          role: "user",
          content: [
            ...(text ? [{ type: "input_text" as const, text }] : []),
            ...images.map((im) => ({
              type: "input_image" as const,
              image_url: `data:${im.mimeType};base64,${im.data}`,
            })),
          ],
        });
      } else if (images.length > 0) {
        const note = images.map((im) => `[image omitted: ${im.alt ?? im.mimeType}]`).join("\n");
        items.push({ type: "message", role: "user", content: text ? `${text}\n${note}` : note });
      } else {
        items.push({ type: "message", role: "user", content: text });
      }
      continue;
    }

    if (msg.role === "assistant") {
      for (const block of msg.content) {
        if (block.type === "reasoning") {
          // Replay encrypted reasoning ONLY to the exact same model
          const isSameModel =
            block.model !== undefined &&
            sameModelId(block.model, currentModel.id, block.provider, currentModel.provider);
          const kind = (block as { kind?: string }).kind;
          const isCompatibleKind =
            kind === undefined || kind === "openai-encrypted" || kind === "xai-encrypted";

          if (isSameModel && isCompatibleKind && block.opaque) {
            const { id, encrypted } = unpackReasoningOpaque(block.opaque);
            items.push({
              type: "reasoning",
              ...(id ? { id } : {}),
              encrypted_content: encrypted,
              summary: block.text ? [{ type: "summary_text", text: block.text }] : [],
            });
          }
          // Note: If from another model/provider, foreign reasoning is dropped per Invariant 2.
        } else if (block.type === "text") {
          items.push({
            type: "message",
            role: "assistant",
            content: block.text,
            ...(block.phase ? { phase: block.phase } : {}),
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
          if (cBlock.model && sameModelId(cBlock.model, currentModel.id) && cBlock.opaque) {
            items.push({
              type: "compaction",
              encrypted_content: cBlock.opaque,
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
          const wrappedText = wrapUntrustedToolResult(callId, resultText);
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
        content: [
          {
            type: "text",
            text:
              typeof item.content === "string"
                ? item.content
                : item.content
                    .filter(
                      (p): p is Extract<ResponsesInputPart, { type: "input_text" }> =>
                        p.type === "input_text",
                    )
                    .map((p) => p.text)
                    .join("\n"),
          },
        ],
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
      const text = unwrapUntrustedToolResult(raw);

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
            text: item.summary.map((p) => p.text).join("\n\n") || undefined,
            opaque: item.encrypted_content
              ? packReasoningOpaque(item.id, item.encrypted_content)
              : undefined,
            provider,
            model,
          },
        ],
      });
      continue;
    }

    if (item.type === "compaction") {
      canonical.push({
        id: generateEventId(),
        role: "assistant",
        content: [
          {
            type: "reasoning",
            text: "[compaction]",
            opaque: item.encrypted_content,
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
 * Effort to send: the catalog mapping (caps.reasoning.levels) decides; a model
 * without one falls back to the provider quirk map. A level with no mapping is
 * never passed through raw (no "max"/"minimal" guessing): nothing is sent and
 * the model default applies.
 */
function responsesEffort(req: NormalizedRequest, quirks: Quirks): string | undefined {
  if (!req.effort) return undefined;
  const reasoning = req.model.caps.reasoning;
  if (reasoning && typeof reasoning === "object") {
    return catalogEffortValue(reasoning, req.effort);
  }
  const quirkValue = quirks.effortParam?.values?.[req.effort];
  return typeof quirkValue === "string" && quirkValue ? quirkValue : undefined;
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
      // Responses treats a missing `strict` as true, which rejects optional parameters.
      strict: t.strict ?? false,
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

  // stop, presence_penalty and frequency_penalty are not Responses API
  // parameters (Chat Completions only); they are never sent.

  // Reasoning configuration and include parameter
  if (req.model.caps.reasoning) {
    payload.include = ["reasoning.encrypted_content"];
    payload.reasoning = { summary: "auto" };
    const effort = responsesEffort(req, quirks);
    if (effort) payload.reasoning.effort = effort;
  }

  if (req.model.provider === "openai" && req.metadata?.sessionId) {
    payload.prompt_cache_key = req.metadata.sessionId;
  }

  // Structured output: only for models the catalog says take a JSON schema.
  if (req.responseFormat?.type === "json_schema" && req.model.caps.jsonSchema) {
    payload.text = {
      format: {
        type: "json_schema",
        name: req.responseFormat.name,
        schema: req.responseFormat.schema,
        strict: false,
      },
    };
  }

  // Provider compaction threshold (F4)
  if (req.providerOptions?.compactThreshold !== undefined) {
    payload.context_management = [
      { type: "compaction", compact_threshold: req.providerOptions.compactThreshold as number },
    ];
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
  let sawTerminal = false;

  const outputItems = new Map<number, ItemAccumulator>();
  const emittedBlocks: ContentBlock[] = [];
  // Text of each message item, in arrival order of its output_item.done, so the final
  // message keeps the order reasoning -> text -> calls the API produced.
  const textByIndex = new Map<number, string>();
  let textItemsDone = 0;
  let sawRefusal = false;
  // function_call items that reached response.output_item.done.
  const doneCalls = new Set<number>();
  // tool_call.end events for args that only parsed after repair (or items
  // marked incomplete): held until the final status is known (P06-T03).
  const deferredToolEnds: Extract<StreamEvent, { type: "tool_call.end" }>[] = [];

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
        const oi = typeof parsed.output_index === "number" ? parsed.output_index : 0;
        textByIndex.set(oi, (textByIndex.get(oi) ?? "") + delta);
        yield { type: "text.delta", text: delta };
      }
      continue;
    }

    // 1b. A refusal is shown as text and ends the turn with stopReason "refusal".
    if (eventType === "response.refusal.delta") {
      const delta = typeof parsed.delta === "string" ? parsed.delta : "";
      if (delta) {
        sawRefusal = true;
        accumulatedText += delta;
        const oi = typeof parsed.output_index === "number" ? parsed.output_index : 0;
        textByIndex.set(oi, (textByIndex.get(oi) ?? "") + delta);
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
          summaryText: summaryToText(item.summary) ?? "",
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

        doneCalls.add(outputIndex);
        const parsedArgs = parseToolArgs(rawArgs);
        const incomplete = item.status === "incomplete";

        emittedBlocks.push({
          type: "tool_call",
          id: callId,
          name,
          args: parsedArgs.args,
        });

        const endEvent = {
          type: "tool_call.end" as const,
          index: outputIndex,
          args: parsedArgs.args,
          argsRaw: rawArgs,
          valid: parsedArgs.valid && !incomplete,
        };
        if (parsedArgs.repaired) {
          deferredToolEnds.push(endEvent);
        } else {
          yield endEvent;
        }
      } else if (itemType === "reasoning" || acc?.type === "reasoning") {
        const encryptedContent =
          (typeof item.encrypted_content === "string"
            ? item.encrypted_content
            : acc?.encryptedContent) || undefined;
        const summaryText = (summaryToText(item.summary) ?? acc?.summaryText) || undefined;

        const itemId = typeof item.id === "string" ? item.id : acc?.id;
        const reasoningBlock: Extract<ContentBlock, { type: "reasoning" }> = {
          type: "reasoning",
          text: summaryText,
          opaque: encryptedContent ? packReasoningOpaque(itemId, encryptedContent) : undefined,
          provider,
          model,
        };

        emittedBlocks.push(reasoningBlock);
        yield {
          type: "reasoning.done",
          block: reasoningBlock,
        };
      } else if (itemType === "message") {
        let text = textByIndex.get(outputIndex) ?? "";
        if (!text && Array.isArray(item.content)) {
          for (const part of item.content as Array<Record<string, unknown>>) {
            if (part.type === "output_text" && typeof part.text === "string") text += part.text;
            else if (part.type === "refusal" && typeof part.refusal === "string") {
              sawRefusal = true;
              text += part.refusal;
            }
          }
        }
        if (text) {
          emittedBlocks.push({
            type: "text",
            text,
            ...(typeof item.phase === "string" ? { phase: item.phase } : {}),
          });
          textItemsDone++;
        }
      } else if (itemType === "compaction" || acc?.type === "compaction") {
        const opaque = typeof item.encrypted_content === "string" ? item.encrypted_content : "";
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

    // 6. Response finished: response.completed / response.incomplete
    if (eventType === "response.completed" || eventType === "response.incomplete") {
      sawTerminal = true;
      const resp = parsed.response as Record<string, unknown> | undefined;
      if (resp) {
        const usageObj = resp.usage as Record<string, unknown> | undefined;
        if (usageObj) {
          const inputTokens = typeof usageObj.input_tokens === "number" ? usageObj.input_tokens : 0;
          const outputTokens =
            typeof usageObj.output_tokens === "number" ? usageObj.output_tokens : 0;
          const inDetails = usageObj.input_tokens_details as Record<string, unknown> | undefined;
          const outDetails = usageObj.output_tokens_details as Record<string, unknown> | undefined;

          const cacheReadTokens =
            typeof inDetails?.cached_tokens === "number" ? inDetails.cached_tokens : undefined;
          const reasoningTokens =
            typeof outDetails?.reasoning_tokens === "number"
              ? outDetails.reasoning_tokens
              : undefined;

          const cacheWriteTokens =
            typeof inDetails?.cache_write_tokens === "number"
              ? inDetails.cache_write_tokens
              : undefined;

          finalUsage = {
            // input_tokens includes cached reads and writes: report only the rest.
            inputTokens: Math.max(
              0,
              inputTokens - (cacheReadTokens ?? 0) - (cacheWriteTokens ?? 0),
            ),
            outputTokens,
            ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
            ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
            ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
          };

          yield { type: "usage", usage: finalUsage };
        }

        const status = typeof resp.status === "string" ? resp.status : "completed";
        if (status === "completed") {
          stopReason = emittedBlocks.some((b) => b.type === "tool_call")
            ? "tool_use"
            : sawRefusal
              ? "refusal"
              : "end_turn";
        } else if (status === "incomplete" || eventType === "response.incomplete") {
          const details = resp.incomplete_details as Record<string, unknown> | undefined;
          const reason = typeof details?.reason === "string" ? details.reason : undefined;
          stopReason = reason === "content_filter" ? "content_filter" : "max_tokens";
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
      const code =
        typeof errObj.code === "string"
          ? errObj.code
          : typeof parsed.code === "string"
            ? parsed.code
            : undefined;

      throw classifyProviderError(
        { status: streamErrorStatus(code), message, code },
        { provider, model },
      );
    }
  }

  if (!sawTerminal) throw streamTruncatedError(provider);

  // Repaired args are valid only when the response did not hit the output limit.
  for (const evt of deferredToolEnds) {
    yield { ...evt, valid: evt.valid && stopReason !== "max_tokens" };
  }
  // A function_call cut off before output_item.done: on max_tokens surface it
  // (the loop answers it with TOOL_ARGS_TRUNCATED), never as a valid call.
  if (stopReason === "max_tokens") {
    for (const [index, acc] of outputItems.entries()) {
      if (acc.type !== "function_call" || doneCalls.has(index) || !acc.name) continue;
      const parsedArgs = parseToolArgs(acc.argumentsRaw || "{}");
      emittedBlocks.push({
        type: "tool_call",
        id: acc.callId || acc.id,
        name: acc.name,
        args: parsedArgs.args,
      });
      yield {
        type: "tool_call.end",
        index,
        args: parsedArgs.args,
        argsRaw: acc.argumentsRaw,
        valid: false,
      };
    }
  }

  // Construct final canonical assistant message
  const finalBlocks: ContentBlock[] = [];
  // Without message items (streams that skip output_item.done) fall back to the
  // accumulated deltas, placed first.
  if (accumulatedText && textItemsDone === 0) {
    finalBlocks.push({ type: "text", text: accumulatedText });
  }
  for (const b of emittedBlocks) {
    const alreadyPresent = finalBlocks.some((existing) => {
      if (existing.type !== b.type) return false;
      if (existing.type === "text") return false;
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

/** Reasoning summary text from a wire item: an array of summary_text parts (or a legacy string). */
function summaryToText(summary: unknown): string | undefined {
  if (typeof summary === "string") return summary;
  if (!Array.isArray(summary)) return undefined;
  const parts = summary
    .map((p) => (p && typeof p === "object" ? (p as { text?: unknown }).text : undefined))
    .filter((t): t is string => typeof t === "string" && t.length > 0);
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}
