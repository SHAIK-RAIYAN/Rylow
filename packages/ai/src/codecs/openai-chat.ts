import {
  type ContentBlock,
  createRylowError,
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
import { openAIToolParameters } from "../tool-schema.js";
import type {
  Effort,
  NormalizedRequest,
  StopReason,
  StreamEvent,
  ToolChoice,
  Usage,
} from "../types.js";
import { unwrapUntrustedToolResult, wrapUntrustedToolResult } from "../untrusted.js";

export interface OpenAIToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export type OpenAIChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface OpenAIChatWireMessage {
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content?: string | OpenAIChatContentPart[] | null | undefined;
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
  response_format?:
    | {
        type: "json_schema";
        json_schema: { name: string; schema: Record<string, unknown>; strict: boolean };
      }
    | undefined;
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
  const trimmed = raw.trim();
  const out: string[] = [];
  const stack: string[] = [];
  let inString = false;
  let escaped = false;

  for (const ch of trimmed) {
    if (inString) {
      out.push(ch);
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out.push(ch);
    } else if (ch === "{" || ch === "[") {
      stack.push(ch === "{" ? "}" : "]");
      out.push(ch);
    } else if (ch === "}" || ch === "]") {
      // A trailing comma before a closer is dropped (outside strings only).
      let k = out.length - 1;
      while (k >= 0 && /\s/.test(out[k] ?? "")) k--;
      if (out[k] === ",") out.splice(k, 1);
      if (stack[stack.length - 1] === ch) stack.pop();
      out.push(ch);
    } else {
      out.push(ch);
    }
  }

  if (inString) {
    // A cut-off backslash escape cannot be completed; drop it before closing the string.
    if (escaped) out.pop();
    out.push('"');
  }
  // Drop a dangling comma at the end of the text, then close open delimiters in reverse order.
  let k = out.length - 1;
  while (k >= 0 && /\s/.test(out[k] ?? "")) k--;
  if (out[k] === ",") out.splice(k, 1);
  while (stack.length > 0) out.push(stack.pop() as string);
  return out.join("");
}

export interface ParsedToolArgs {
  args: Record<string, unknown>;
  /** False when the arguments could not be parsed even after repair. */
  valid: boolean;
  /** True when the raw JSON only parsed after {@link repairJson} closed it. */
  repaired: boolean;
}

/**
 * Parses streamed tool-call arguments, falling back to {@link repairJson}.
 * Callers must treat `repaired` args as truncated (not valid) when the turn
 * hit the output limit: closing the braces of cut-off JSON yields partial
 * content (P06-T03).
 */
export function parseToolArgs(raw: string): ParsedToolArgs {
  const toArgs = (p: unknown): Record<string, unknown> =>
    typeof p === "object" && p !== null && !Array.isArray(p)
      ? (p as Record<string, unknown>)
      : { value: p };
  try {
    return { args: toArgs(JSON.parse(raw)), valid: true, repaired: false };
  } catch {
    try {
      return { args: toArgs(JSON.parse(repairJson(raw))), valid: true, repaired: true };
    } catch {
      return { args: {}, valid: false, repaired: false };
    }
  }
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
  vision?: boolean | undefined,
  provider?: string | undefined,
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
      const images = msg.content.filter(
        (b): b is Extract<ContentBlock, { type: "image" }> => b.type === "image",
      );
      if (images.length > 0 && vision) {
        wireMessages.push({
          role: "user",
          content: [
            ...(userText ? [{ type: "text" as const, text: userText }] : []),
            ...images.map((im) => ({
              type: "image_url" as const,
              image_url: { url: `data:${im.mimeType};base64,${im.data}` },
            })),
          ],
        });
      } else if (images.length > 0) {
        // A text-only model: say that an image was there instead of dropping it silently.
        const note = images.map((im) => `[image omitted: ${im.alt ?? im.mimeType}]`).join("\n");
        wireMessages.push({ role: "user", content: userText ? `${userText}\n${note}` : note });
      } else {
        wireMessages.push({ role: "user", content: userText });
      }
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
            sameModelId(block.model, currentModel, block.provider, provider);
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

          const wrappedText = wrapUntrustedToolResult(block.toolCallId, resultText);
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
/** Text of a wire message's content (string, or the text parts of a multimodal array). */
function wireText(content: string | OpenAIChatContentPart[] | null | undefined): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((p): p is Extract<OpenAIChatContentPart, { type: "text" }> => p.type === "text")
    .map((p) => p.text)
    .join("\n");
}

export function decodeHistory(wireMessages: OpenAIChatWireMessage[]): Message[] {
  const canonical: Message[] = [];

  for (const wire of wireMessages) {
    if (wire.role === "system" || wire.role === "developer") {
      canonical.push({
        id: generateEventId(),
        role: "system",
        content: [{ type: "text", text: wireText(wire.content) }],
      });
      continue;
    }

    if (wire.role === "user") {
      canonical.push({
        id: generateEventId(),
        role: "user",
        content: [{ type: "text", text: wireText(wire.content) }],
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
        blocks.push({ type: "text", text: wireText(wire.content) });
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
      const raw = wireText(wire.content);
      // Strip untrusted wrapping if present for canonical representation
      const text = unwrapUntrustedToolResult(raw);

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
export function mapOpenAIEffort(effort: Effort, quirks?: Quirks): string | undefined {
  if (quirks?.effortParam?.values) {
    const custom = quirks.effortParam.values[effort];
    if (custom) return custom;
  }
  switch (effort) {
    case "minimal":
    case "low":
    case "medium":
    case "high":
      return effort;
    default:
      // "max" has no Chat Completions equivalent unless a provider quirk maps it.
      return undefined;
  }
}

/**
 * reasoning_effort to send: the catalog mapping (caps.reasoning.levels) when
 * the model has one, else the provider quirk / default map for a model that
 * is marked reasoning-capable. Nothing is sent otherwise (model default).
 */
function chatEffort(req: NormalizedRequest, quirks: Quirks): string | undefined {
  const reasoning = req.model.caps.reasoning;
  if (req.effort === undefined || !reasoning) return undefined;
  if (typeof reasoning === "object") return catalogEffortValue(reasoning, req.effort);
  return mapOpenAIEffort(req.effort, quirks);
}

/**
 * Build request payload for OpenAI Chat Completions.
 */
export function buildOpenAIChatRequest(
  req: NormalizedRequest,
  quirks: Quirks = {},
): OpenAIChatRequestPayload {
  const toolsPresent = (req.tools.length > 0 && req.model.caps.tools) || false;
  const messages = encodeHistory(
    req.messages,
    quirks,
    req.model.id,
    toolsPresent,
    req.model.caps.vision === true,
    req.model.provider,
  );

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
    payload.tools = req.tools.map((t) => {
      const { parameters, strict } = openAIToolParameters(t);
      return {
        type: "function" as const,
        function: {
          name: t.name,
          description: t.description,
          parameters,
          ...(t.strict !== undefined ? { strict } : {}),
        },
      };
    });

    if (req.toolChoice && !quirks.noToolChoice) {
      payload.tool_choice = encodeToolChoice(req.toolChoice);
    }
  }

  if (req.maxOutputTokens > 0) {
    // Newer OpenAI models reject max_tokens; the 400 repair path switches to
    // max_completion_tokens via providerOptions.maxTokensField.
    if (req.providerOptions?.maxTokensField === "max_completion_tokens") {
      payload.max_completion_tokens = req.maxOutputTokens;
    } else {
      payload.max_tokens = req.maxOutputTokens;
    }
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

  const effort = chatEffort(req, quirks);
  if (effort) {
    payload.reasoning_effort = effort;
  }

  // Structured output: only for models the catalog says take a JSON schema.
  if (req.responseFormat?.type === "json_schema" && req.model.caps.jsonSchema) {
    payload.response_format = {
      type: "json_schema",
      json_schema: {
        name: req.responseFormat.name,
        schema: req.responseFormat.schema,
        strict: false,
      },
    };
  }

  if (quirks.noParallelTools) {
    payload.parallel_tool_calls = false;
  }

  return payload;
}

interface ToolAccumulator {
  id: string;
  /** Id the server sent for this call ("" when none); decides whether a chunk starts a new call. */
  wireId: string;
  name: string;
  argsRaw: string;
}

/**
 * Parse an SSE stream from an OpenAI Chat Completions endpoint into canonical StreamEvents.
 */
export async function* parseOpenAIChatStream(
  byteStream: AsyncIterable<Uint8Array | string>,
  options: { model: string; provider?: string | undefined; quirks?: Quirks },
): AsyncGenerator<StreamEvent, void, unknown> {
  const model = options.model;
  let started = false;
  let sawTerminal = false;
  let accumulatedText = "";
  let accumulatedReasoning = "";
  let stopReason: StopReason = "end_turn";
  let finalUsage: Usage | undefined;

  let sawRefusal = false;
  const toolCalls = new Map<number, ToolAccumulator>();
  // Tool call id -> accumulator index, for providers that omit `index`.
  const callIndexById = new Map<string, number>();
  // Wire index -> accumulator index, for servers that give several parallel calls the same
  // index and tell them apart only by id (Ollama /v1 sends every call at index 0).
  const wireIndexRedirect = new Map<number, number>();

  for await (const sse of parseSSEStream(byteStream)) {
    if (sse.data === "[DONE]") {
      sawTerminal = true;
      break;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(sse.data) as Record<string, unknown>;
    } catch {
      continue;
    }

    // OpenRouter and other gateways report upstream failures as an error chunk.
    if (parsed.error && typeof parsed.error === "object") {
      const err = parsed.error as Record<string, unknown>;
      const message = typeof err.message === "string" ? err.message : "Provider stream error";
      const errType =
        typeof err.code === "string"
          ? err.code
          : typeof err.type === "string"
            ? err.type
            : undefined;
      throw classifyProviderError(
        {
          status: Number(err.code) || streamErrorStatus(errType),
          message,
          ...(errType ? { code: errType } : {}),
        },
        { provider: options.provider, model },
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

      // OpenAI: prompt_tokens_details.cached_tokens; DeepSeek: prompt_cache_hit_tokens.
      const cacheReadTokens =
        typeof promptDetails?.cached_tokens === "number"
          ? promptDetails.cached_tokens
          : typeof u.prompt_cache_hit_tokens === "number"
            ? u.prompt_cache_hit_tokens
            : undefined;
      const reasoningTokens =
        typeof completionDetails?.reasoning_tokens === "number"
          ? completionDetails.reasoning_tokens
          : undefined;

      // OpenRouter always reports what the request cost (credits = USD): trust it over the catalog.
      const reportedCost =
        typeof u.cost === "number" && Number.isFinite(u.cost) && u.cost >= 0 ? u.cost : undefined;
      const cacheWriteTokens =
        typeof promptDetails?.cache_write_tokens === "number"
          ? promptDetails.cache_write_tokens
          : undefined;

      finalUsage = {
        // prompt_tokens includes cached reads (and OpenRouter cache writes): report only the rest.
        inputTokens: Math.max(0, inputTokens - (cacheReadTokens ?? 0) - (cacheWriteTokens ?? 0)),
        outputTokens,
        ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
        ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
        ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
        ...(reportedCost !== undefined
          ? { costUsd: reportedCost, costSource: "provider-reported" as const }
          : {}),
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

      // A refusal arrives as its own delta field: show it and end with stopReason "refusal".
      if (typeof delta.refusal === "string" && delta.refusal.length > 0) {
        sawRefusal = true;
        accumulatedText += delta.refusal;
        yield { type: "text.delta", text: delta.refusal };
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
          // Some providers omit `index`: a new id starts a new call, anything
          // else continues the most recent one.
          let index: number;
          if (typeof tc.index === "number") {
            index = wireIndexRedirect.get(tc.index) ?? tc.index;
            const known = toolCalls.get(index);
            if (known?.wireId && typeof tc.id === "string" && tc.id && tc.id !== known.wireId) {
              // A different id on a used index is a new call, not more arguments.
              const fresh = Math.max(...toolCalls.keys()) + 1;
              wireIndexRedirect.set(tc.index, fresh);
              index = fresh;
            }
          } else if (typeof tc.id === "string" && tc.id && !callIndexById.has(tc.id)) {
            index = toolCalls.size === 0 ? 0 : Math.max(...toolCalls.keys()) + 1;
          } else if (typeof tc.id === "string" && callIndexById.has(tc.id)) {
            index = callIndexById.get(tc.id) ?? 0;
          } else {
            index = toolCalls.size === 0 ? 0 : Math.max(...toolCalls.keys());
          }
          if (typeof tc.id === "string" && tc.id) callIndexById.set(tc.id, index);
          let acc = toolCalls.get(index);

          if (!acc) {
            // Servers that send empty or repeated ids (llama.cpp, Jan, Ollama /v1) get ours.
            const id =
              !options.quirks?.toolCallIdsMissing && typeof tc.id === "string" && tc.id
                ? tc.id
                : generateId("call");
            const fn = tc.function as Record<string, unknown> | undefined;
            const name = typeof fn?.name === "string" ? fn.name : "";
            acc = { id, wireId: typeof tc.id === "string" ? tc.id : "", name, argsRaw: "" };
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
          if (typeof tc.id === "string" && tc.id && !acc.wireId) acc.wireId = tc.id;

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

    if (choice.finish_reason) {
      sawTerminal = true;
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

  if (!sawTerminal) throw streamTruncatedError(options.provider ?? model);
  if (sawRefusal && stopReason !== "max_tokens") stopReason = "refusal";

  // Finalize all accumulated tool calls. Args that only parsed after repair
  // were cut off when the turn hit the output limit: never report them valid.
  const finalized = new Map<number, ReturnType<typeof parseToolArgs>>();
  for (const [index, acc] of toolCalls.entries()) {
    const parsed = parseToolArgs(acc.argsRaw.trim() || "{}");
    finalized.set(index, parsed);
    yield {
      type: "tool_call.end",
      index,
      args: parsed.args,
      argsRaw: acc.argsRaw,
      valid: parsed.valid && !(parsed.repaired && stopReason === "max_tokens"),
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
        provider: options.provider ?? "openai",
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
      provider: options.provider ?? "openai",
      model,
    });
  }
  if (accumulatedText.length > 0) {
    contentBlocks.push({ type: "text", text: accumulatedText });
  }
  for (const [index, acc] of toolCalls.entries()) {
    contentBlocks.push({
      type: "tool_call",
      id: acc.id,
      name: acc.name,
      args: finalized.get(index)?.args ?? {},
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
 * Only real context overflows: a message such as "Unsupported parameter:
 * 'max_tokens'" also mentions tokens but must reach the 400 repair path.
 */
function isContextOverflowMessage(message: string, bodyText: string): boolean {
  const lower = message.toLowerCase();
  return (
    bodyText.includes("context_length_exceeded") ||
    lower.includes("maximum context length") ||
    lower.includes("too many tokens in the prompt")
  );
}

/** Message text from the error shapes chat servers use: OpenAI, Ollama, Mistral, gateways. */
export function chatErrorMessage(parsed: unknown): { message?: string; code?: string } {
  if (!parsed || typeof parsed !== "object") return {};
  const obj = parsed as Record<string, unknown>;
  const err = obj.error;
  let code: string | undefined;
  let message: string | undefined;
  if (typeof err === "string") message = err;
  else if (err && typeof err === "object") {
    const e = err as Record<string, unknown>;
    if (typeof e.message === "string") message = e.message;
    if (typeof e.code === "string") code = e.code;
    else if (typeof e.type === "string") code = e.type;
  }
  if (message === undefined && typeof obj.message === "string") message = obj.message;
  if (message === undefined && typeof obj.detail === "string") message = obj.detail;
  if (message === undefined && Array.isArray(obj.detail)) {
    message = obj.detail
      .map((d) =>
        d && typeof d === "object" && typeof (d as { msg?: unknown }).msg === "string"
          ? (d as { msg: string }).msg
          : "",
      )
      .filter(Boolean)
      .join("; ");
  }
  return { ...(message ? { message } : {}), ...(code ? { code } : {}) };
}

/**
 * Map chat-completions HTTP errors to canonical RylowError through the shared
 * classifier (quota, model-not-found, 413, 422 included). Only the context-overflow
 * wording of OpenAI-style bodies is decided here.
 * Normative reference: docs/blueprint/providers/PROVIDER_ADAPTERS.md §8
 */
export function parseOpenAIChatError(
  status: number,
  bodyText: string,
  provider?: string | undefined,
): RylowError {
  let message = `${provider ?? "Provider"} API HTTP ${status}`;
  let code: string | undefined;
  try {
    const found = chatErrorMessage(JSON.parse(bodyText));
    if (found.message) message = found.message;
    code = found.code;
  } catch {
    if (bodyText) message = bodyText;
  }

  if (status === 400 && isContextOverflowMessage(message, bodyText)) {
    return createRylowError({
      code: "CONTEXT_OVERFLOW",
      class: "context",
      userMessage: message,
      retryable: false,
      audience: "user",
      cause: { status, message },
    });
  }
  return classifyProviderError({ status, message, ...(code ? { code } : {}) }, { provider });
}
