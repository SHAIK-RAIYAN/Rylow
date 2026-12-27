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
import type { Quirks } from "../quirks.js";
import { parseSSEStream } from "../sse.js";
import { sanitizeForAnthropic } from "../tool-schema.js";
import type {
  ModelInfo,
  NormalizedRequest,
  StopReason,
  StreamEvent,
  ToolChoice,
  Usage,
} from "../types.js";
import { wrapUntrustedToolResult } from "../untrusted.js";
import { isVolatileContextText } from "../volatile-context.js";
import { parseToolArgs } from "./openai-chat.js";

export interface AnthropicCacheControl {
  type: "ephemeral";
  /** "1h" keeps the entry an hour (write costs 2x input); absent means the 5 minute default. */
  ttl?: "5m" | "1h" | undefined;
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

export type AnthropicToolChoice =
  | { type: "auto" }
  | { type: "any" }
  | { type: "none" }
  | { type: "tool"; name: string };

export interface AnthropicRequestPayload {
  model: string;
  messages: AnthropicWireMessage[];
  system?:
    | Array<{ type: "text"; text: string; cache_control?: AnthropicCacheControl | undefined }>
    | undefined;
  max_tokens: number;
  stream: true;
  tools?: AnthropicTool[] | undefined;
  tool_choice?: AnthropicToolChoice | undefined;
  output_config?:
    | {
        effort?: string | undefined;
        format?: { type: "json_schema"; schema: Record<string, unknown> } | undefined;
      }
    | undefined;
  thinking?:
    | {
        type: "adaptive" | "enabled";
        budget_tokens?: number | undefined;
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
  currentModel: ModelInfo,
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
          // The API rejects empty or whitespace-only text blocks.
          if (!b.text.trim()) continue;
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
          // Thinking block replay (F5): blocks go back unchanged; the API drops,
          // unbilled, any block the current model cannot read. Only Anthropic
          // blocks are replayed: a signature from another provider means nothing here.
          // A block from this endpoint's own provider replays. A legacy block with no provider
          // replays only when it carries a signature (only Anthropic issues those).
          const target = currentModel.provider || "anthropic";
          const sameProvider = b.provider === target;
          const legacy = b.provider === undefined;
          if ((sameProvider || legacy) && b.signature) {
            blocks.push({ type: "thinking", thinking: b.text ?? "", signature: b.signature });
          } else if (sameProvider && b.opaque) {
            // redacted_thinking is stored as opaque data without a signature.
            blocks.push({ type: "redacted_thinking", data: b.opaque });
          }
        } else if (b.type === "text") {
          if (!b.text.trim()) continue;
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
          const wrapped = wrapUntrustedToolResult(callId, text);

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
): AnthropicToolChoice {
  if (choice === "none") {
    return { type: "none" };
  }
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
        input_schema: sanitizeForAnthropic(t.inputSchema),
        ...(isLastTool ? { cache_control: { type: "ephemeral" } } : {}),
      };
    });

    if (req.toolChoice) {
      payload.tool_choice = encodeAnthropicToolChoice(req.toolChoice, forcedToolChoice);
    }
  }

  // 3. Effort and thinking (F5). Current models run adaptive thinking by default and take
  // only output_config.effort, sent when the catalog maps the requested level to a native
  // value ("minimal" is never sent; with no effort nothing is sent and the model default
  // applies). The catalog's `thinking` mode adds the thinking config for the others:
  // "adaptive" for models that think only when asked, "budget" for models that need
  // thinking {type:"enabled", budget_tokens}. A forced tool choice rules thinking out.
  const reasoningMap = req.model.caps.reasoning;
  const thinkingMode =
    typeof reasoningMap === "object" && reasoningMap !== null ? reasoningMap.thinking : undefined;
  const forcedChoice =
    payload.tool_choice !== undefined &&
    (payload.tool_choice.type === "any" || payload.tool_choice.type === "tool");
  let thinkingOn = false;
  if (thinkingMode === "budget") {
    const level = req.effort ?? (typeof reasoningMap === "object" ? reasoningMap?.default : null);
    const budget = level ? thinkingBudgetFor(level, payload.max_tokens) : undefined;
    if (budget !== undefined && !forcedChoice) {
      payload.thinking = { type: "enabled", budget_tokens: budget };
      thinkingOn = true;
    }
  } else {
    const effort = catalogEffortValue(reasoningMap, req.effort, ["minimal"]);
    if (effort) payload.output_config = { effort };
    if (thinkingMode === "adaptive" && !forcedChoice) {
      payload.thinking = { type: "adaptive" };
      thinkingOn = true;
    }
  }

  // Structured output (GA): output_config.format, only for models that take a JSON schema.
  if (req.responseFormat?.type === "json_schema" && req.model.caps.jsonSchema) {
    payload.output_config = {
      ...payload.output_config,
      format: { type: "json_schema", schema: req.responseFormat.schema },
    };
  }

  // 4. Stop sequences
  if (req.stop && req.stop.length > 0) {
    payload.stop_sequences = req.stop;
  }

  // 5. Sampling params (F5: omitted on newer models where caps.samplingParams === false)
  if (req.temperature !== undefined && req.model.caps.samplingParams !== false && !thinkingOn) {
    payload.temperature = req.temperature;
  }

  applyCacheBreakpoints(payload);
  if (req.providerOptions?.anthropicCacheTtl === "1h") applyCacheTtl(payload, "1h");
  return payload;
}

/** Sets one TTL on every breakpoint (entries with a longer TTL must come first, so all match). */
function applyCacheTtl(payload: AnthropicRequestPayload, ttl: "5m" | "1h"): void {
  for (const s of payload.system ?? []) if (s.cache_control) s.cache_control.ttl = ttl;
  for (const t of payload.tools ?? []) if (t.cache_control) t.cache_control.ttl = ttl;
  for (const m of payload.messages) {
    if (typeof m.content === "string") continue;
    for (const b of m.content) {
      if ("cache_control" in b && b.cache_control) b.cache_control.ttl = ttl;
    }
  }
}

/** Thinking token budget for an effort level, clamped to [1024, max_tokens - 1]. */
function thinkingBudgetFor(level: string, maxTokens: number): number | undefined {
  const table: Record<string, number> = {
    minimal: 1024,
    low: 2048,
    medium: 8192,
    high: 16384,
    xhigh: 24576,
    max: 32768,
  };
  const want = table[level];
  if (want === undefined || maxTokens <= 1024) return undefined;
  return Math.max(1024, Math.min(want, maxTokens - 1));
}

/** The API accepts at most this many cache_control breakpoints per request. */
const MAX_CACHE_BREAKPOINTS = 4;

/**
 * Prompt caching: breakpoints on the last tool (set when tools are encoded),
 * the last system block and the last cacheable block of the last user turn.
 * The system prompt is stable across turns, so caching it saves real cost.
 * Extra cacheHint markers are dropped, oldest first, to stay within the limit.
 */
function applyCacheBreakpoints(payload: AnthropicRequestPayload): void {
  const ephemeral: AnthropicCacheControl = { type: "ephemeral" };
  const lastSystem = payload.system?.[payload.system.length - 1];
  if (lastSystem) lastSystem.cache_control = ephemeral;

  let lastUserBlock: { cache_control?: AnthropicCacheControl | undefined } | undefined;
  for (let i = payload.messages.length - 1; i >= 0 && !lastUserBlock; i--) {
    const turn = payload.messages[i];
    if (turn?.role !== "user") continue;
    if (typeof turn.content === "string") {
      turn.content = [{ type: "text", text: turn.content }];
    }
    for (let j = turn.content.length - 1; j >= 0; j--) {
      const b = turn.content[j];
      // The per-turn volatile context block changes every request: the
      // breakpoint goes on the last stable block before it.
      if (b?.type === "text" && isVolatileContextText(b.text)) continue;
      if (b && (b.type === "text" || b.type === "tool_result")) {
        lastUserBlock = b;
        break;
      }
    }
  }
  if (lastUserBlock) lastUserBlock.cache_control = ephemeral;

  const required = new Set<object>();
  for (const b of [lastSystem, lastUserBlock, payload.tools?.[payload.tools.length - 1]]) {
    if (b?.cache_control) required.add(b);
  }
  const optional: Array<{ cache_control?: AnthropicCacheControl | undefined }> = [];
  for (const sys of payload.system ?? []) {
    if (sys.cache_control && !required.has(sys)) optional.push(sys);
  }
  for (const m of payload.messages) {
    if (typeof m.content === "string") continue;
    for (const b of m.content) {
      if ("cache_control" in b && b.cache_control && !required.has(b)) optional.push(b);
    }
  }
  let total = required.size + optional.length;
  for (const b of optional) {
    if (total <= MAX_CACHE_BREAKPOINTS) break;
    delete b.cache_control;
    total--;
  }
}

/** Per-index state of one streamed content block, kept in arrival order. */
type AnthropicBlockState =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string; signature: string; done: boolean }
  | { kind: "redacted"; data: string; done: boolean }
  | {
      kind: "tool";
      id: string;
      name: string;
      jsonFragments: string;
      stopped: boolean;
      args?: Record<string, unknown> | undefined;
    };

/**
 * Parses an SSE stream from the Anthropic Messages API into canonical StreamEvents.
 *
 * Content blocks are tracked by `index` in arrival order, so the final message
 * keeps the model's order (thinking -> text -> tool_use). A thinking block is
 * kept whenever it carries a signature, even with empty text: newer Claude
 * models omit thinking text by default but still require the signed block to
 * be replayed. `redacted_thinking` is stored opaquely (data in `opaque`, no
 * signature) and replayed unchanged.
 */
export async function* parseAnthropicStream(
  byteStream: AsyncIterable<Uint8Array | string>,
  options: { model: string; provider?: string | undefined; quirks?: Quirks | undefined },
): AsyncGenerator<StreamEvent, void, unknown> {
  const model = options.model;
  const provider = options.provider ?? "anthropic";
  let stopReason: StopReason = "end_turn";
  let finalUsage: Usage | undefined;
  let sawMessageStop = false;

  const blocks = new Map<number, AnthropicBlockState>();
  // tool_call.end events for args that only parsed after repair: held back
  // until stop_reason is known, since max_tokens means they were cut off.
  const deferredToolEnds: Extract<StreamEvent, { type: "tool_call.end" }>[] = [];

  const reasoningBlock = (
    b: Extract<AnthropicBlockState, { kind: "thinking" | "redacted" }>,
  ): Extract<ContentBlock, { type: "reasoning" }> =>
    b.kind === "thinking"
      ? {
          type: "reasoning",
          text: b.text,
          opaque: b.signature,
          signature: b.signature,
          provider,
          model,
        }
      : { type: "reasoning", opaque: b.data, provider, model };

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

        const creation = usageObj.cache_creation as Record<string, unknown> | undefined;
        const write1h =
          typeof creation?.ephemeral_1h_input_tokens === "number"
            ? creation.ephemeral_1h_input_tokens
            : undefined;

        finalUsage = {
          inputTokens,
          outputTokens: 0,
          ...(write1h ? { cacheWrite1hTokens: write1h } : {}),
          ...(cacheCreationTokens !== undefined ? { cacheWriteTokens: cacheCreationTokens } : {}),
          ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
        };
      }
      continue;
    }

    // 2. content_block_start: a text, thinking, redacted_thinking or tool_use block
    if (eventType === "content_block_start") {
      const index = typeof parsed.index === "number" ? parsed.index : 0;
      const block = parsed.content_block as Record<string, unknown> | undefined;
      if (block) {
        const blockType = typeof block.type === "string" ? block.type : "text";

        if (blockType === "tool_use") {
          const callId = typeof block.id === "string" ? block.id : generateId("call");
          const name = typeof block.name === "string" ? block.name : "";
          blocks.set(index, { kind: "tool", id: callId, name, jsonFragments: "", stopped: false });
          yield {
            type: "tool_call.start",
            index,
            id: callId,
            name,
          };
        } else if (blockType === "thinking") {
          blocks.set(index, {
            kind: "thinking",
            text: typeof block.thinking === "string" ? block.thinking : "",
            signature: typeof block.signature === "string" ? block.signature : "",
            done: false,
          });
        } else if (blockType === "redacted_thinking") {
          blocks.set(index, {
            kind: "redacted",
            data: typeof block.data === "string" ? block.data : "",
            done: false,
          });
        } else if (blockType === "text") {
          const text = typeof block.text === "string" ? block.text : "";
          blocks.set(index, { kind: "text", text });
          if (text) yield { type: "text.delta", text };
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
        const state = blocks.get(index);

        if (deltaType === "text_delta") {
          const text = typeof delta.text === "string" ? delta.text : "";
          if (text) {
            if (state?.kind === "text") state.text += text;
            else if (!state) blocks.set(index, { kind: "text", text });
            yield { type: "text.delta", text };
          }
        } else if (deltaType === "thinking_delta") {
          const thinking = typeof delta.thinking === "string" ? delta.thinking : "";
          if (thinking) {
            if (state?.kind === "thinking") state.text += thinking;
            else if (!state) {
              blocks.set(index, { kind: "thinking", text: thinking, signature: "", done: false });
            }
            yield { type: "reasoning.delta", text: thinking };
          }
        } else if (deltaType === "signature_delta") {
          const sig = typeof delta.signature === "string" ? delta.signature : "";
          if (sig) {
            if (state?.kind === "thinking") state.signature += sig;
            else if (!state) {
              blocks.set(index, { kind: "thinking", text: "", signature: sig, done: false });
            }
          }
        } else if (deltaType === "input_json_delta") {
          const partial = typeof delta.partial_json === "string" ? delta.partial_json : "";
          if (partial) {
            if (state?.kind === "tool") state.jsonFragments += partial;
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

    // 4. content_block_stop: completion of one block
    if (eventType === "content_block_stop") {
      const index = typeof parsed.index === "number" ? parsed.index : 0;
      const state = blocks.get(index);

      if (state?.kind === "tool") {
        state.stopped = true;
        const rawArgs = state.jsonFragments || "{}";
        const parsedArgs = parseToolArgs(rawArgs);
        state.args = parsedArgs.args;

        const endEvent = {
          type: "tool_call.end" as const,
          index,
          args: parsedArgs.args,
          argsRaw: rawArgs,
          valid: parsedArgs.valid,
        };
        if (parsedArgs.repaired) {
          deferredToolEnds.push(endEvent);
        } else {
          yield endEvent;
        }
      } else if (state?.kind === "thinking" || state?.kind === "redacted") {
        state.done = true;
        const keep = state.kind === "thinking" ? state.signature || state.text : state.data;
        if (keep) yield { type: "reasoning.done", block: reasoningBlock(state) };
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
      } else if (rawStop === "model_context_window_exceeded") {
        // The window ran out mid-answer: same as hitting the output limit (cut-off tool calls are invalid).
        stopReason = "max_tokens";
      } else if (rawStop === "schema_enforcement_failed") {
        throw classifyProviderError(
          { status: 400, message: "The model's output did not match the requested schema." },
          { provider, model },
        );
      } else if (rawStop === "server_timeout") {
        throw streamTruncatedError(provider);
      } else if (rawStop !== undefined) {
        // An unknown stop reason is an error, never a complete answer.
        stopReason = "error";
      }

      const usageObj = parsed.usage as Record<string, unknown> | undefined;
      if (usageObj) {
        const outputTokens =
          typeof usageObj.output_tokens === "number" ? usageObj.output_tokens : 0;
        finalUsage = {
          inputTokens: finalUsage?.inputTokens ?? 0,
          ...(finalUsage?.cacheWrite1hTokens
            ? { cacheWrite1hTokens: finalUsage.cacheWrite1hTokens }
            : {}),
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
      sawMessageStop = true;
      break;
    }

    // 7. error: stream-level failure (e.g. overloaded_error) ends the turn.
    if (eventType === "error") {
      const errObj = (parsed.error as Record<string, unknown> | undefined) ?? {};
      const type = typeof errObj.type === "string" ? errObj.type : undefined;
      const message =
        typeof errObj.message === "string" ? errObj.message : "Anthropic stream error";
      throw classifyProviderError(
        { status: streamErrorStatus(type), message, code: type },
        { provider, model },
      );
    }
  }

  if (!sawMessageStop) throw streamTruncatedError(provider);

  // Repaired args are valid only when the turn did not hit the output limit.
  for (const evt of deferredToolEnds) {
    yield { ...evt, valid: evt.valid && stopReason !== "max_tokens" };
  }

  // Final message assembly, in block arrival order.
  const finalBlocks: ContentBlock[] = [];
  for (const [index, state] of blocks.entries()) {
    if (state.kind === "text") {
      if (state.text) finalBlocks.push({ type: "text", text: state.text });
    } else if (state.kind === "thinking") {
      if (state.signature || state.text) {
        const block = reasoningBlock(state);
        if (!state.done) yield { type: "reasoning.done", block };
        finalBlocks.push(block);
      }
    } else if (state.kind === "redacted") {
      if (state.data) {
        const block = reasoningBlock(state);
        if (!state.done) yield { type: "reasoning.done", block };
        finalBlocks.push(block);
      }
    } else if (state.stopped) {
      finalBlocks.push({
        type: "tool_call",
        id: state.id,
        name: state.name,
        args: state.args ?? {},
      });
    } else {
      // A tool block cut off before content_block_stop. On max_tokens surface
      // it (the loop answers it with TOOL_ARGS_TRUNCATED), never as a valid
      // call; otherwise the stream itself is incomplete.
      if (stopReason !== "max_tokens") throw streamTruncatedError(provider);
      const rawArgs = state.jsonFragments || "{}";
      const parsedArgs = parseToolArgs(rawArgs);
      finalBlocks.push({
        type: "tool_call",
        id: state.id,
        name: state.name,
        args: parsedArgs.args,
      });
      yield { type: "tool_call.end", index, args: parsedArgs.args, argsRaw: rawArgs, valid: false };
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
  provider = "anthropic",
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

  return classifyProviderError({ status: res.status, message, code: codeStr }, { provider });
}
