import { type ContentBlock, generateEventId, generateId, type Message } from "@rylow/protocol";
import { classifyProviderError, streamTruncatedError } from "../error-taxonomy.js";
import type { NormalizedRequest, StopReason, StreamEvent, Usage } from "../types.js";
import { buildOpenAIChatRequest } from "./openai-chat.js";

/**
 * Native Ollama /api/chat codec. Ollama's OpenAI-compatible /v1 endpoint
 * cannot set the context length, so a model runs with Ollama's default
 * context (4k below 24 GiB VRAM per docs.ollama.com/context-length) and the
 * system prompt and tool schemas get silently truncated. /api/chat accepts
 * options.num_ctx; Rylow sends 32768 unless settings say otherwise.
 *
 * Request:  { model, messages, tools, stream: true, options: { num_ctx, num_predict } }
 * Response: newline-delimited JSON chunks
 *   { message: { content, thinking?, tool_calls?: [{ function: { name, arguments: {} } }] }, done }
 *   final chunk: { done: true, done_reason, prompt_eval_count, eval_count }
 */

/** Context length sent to Ollama when settings do not set providers.ollama.numCtx. */
export const DEFAULT_OLLAMA_NUM_CTX = 32768;

interface OllamaWireToolCall {
  function: { name: string; arguments: Record<string, unknown> };
}

export interface OllamaChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: OllamaWireToolCall[] | undefined;
  tool_name?: string | undefined;
}

export interface OllamaChatRequest {
  model: string;
  messages: OllamaChatMessage[];
  tools?: Array<{
    type: "function";
    function: { name: string; description?: string; parameters: unknown };
  }>;
  stream: true;
  /** Thinking: off (false), on (true) or a level for models that take one (gpt-oss). */
  think?: boolean | "low" | "medium" | "high" | undefined;
  options: Record<string, number | string[]>;
}

function parseArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Builds the /api/chat body. Messages reuse the Chat Completions encoding
 * (system prompt, untrusted tool-result wrapping) and are then reshaped:
 * tool-call arguments become objects and tool results carry tool_name.
 */
export function buildOllamaChatRequest(
  req: NormalizedRequest,
  numCtx: number = DEFAULT_OLLAMA_NUM_CTX,
): OllamaChatRequest {
  const chat = buildOpenAIChatRequest(req, { streamUsage: false });
  const callNames = new Map<string, string>();
  const messages: OllamaChatMessage[] = [];
  for (const m of chat.messages) {
    if (m.role === "assistant") {
      const calls = (m.tool_calls ?? []).map((tc) => {
        callNames.set(tc.id, tc.function.name);
        return {
          function: { name: tc.function.name, arguments: parseArgs(tc.function.arguments) },
        };
      });
      messages.push({
        role: "assistant",
        content: typeof m.content === "string" ? m.content : "",
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      });
    } else if (m.role === "tool") {
      const name = m.tool_call_id ? callNames.get(m.tool_call_id) : undefined;
      messages.push({
        role: "tool",
        content: typeof m.content === "string" ? m.content : "",
        ...(name ? { tool_name: name } : {}),
      });
    } else {
      messages.push({
        role: m.role === "developer" ? "system" : (m.role as "system" | "user"),
        content: typeof m.content === "string" ? m.content : "",
      });
    }
  }

  const options: Record<string, number | string[]> = { num_ctx: numCtx };
  if (req.maxOutputTokens > 0) options.num_predict = req.maxOutputTokens;
  if (chat.temperature !== undefined) options.temperature = chat.temperature;
  if (chat.top_p !== undefined) options.top_p = chat.top_p;
  if (chat.stop && chat.stop.length > 0) options.stop = chat.stop;

  // /effort reaches Ollama as `think`, for thinking models only.
  const think = req.model.caps.reasoning ? ollamaThink(req.effort) : undefined;

  return {
    model: req.model.id,
    messages,
    ...(chat.tools ? { tools: chat.tools } : {}),
    stream: true,
    ...(think !== undefined ? { think } : {}),
    options,
  };
}

function ollamaThink(effort: NormalizedRequest["effort"]): OllamaChatRequest["think"] {
  switch (effort) {
    case undefined:
      return undefined;
    case "minimal":
    case "low":
      return "low";
    case "medium":
      return "medium";
    default:
      return "high";
  }
}

/** HTTP status an Ollama in-stream error stands for: most are deterministic, not transient. */
function ollamaErrorStatus(message: string): number {
  if (/not found/i.test(message)) return 404;
  if (
    /does not support|doesn'?t support|not support|out of memory|requires more (system )?memory|unable to load|failed to load|invalid|too large/i.test(
      message,
    )
  ) {
    return 400;
  }
  return 500;
}

async function* ndjsonLines(body: AsyncIterable<Uint8Array | string>): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  for await (const chunk of body) {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let nl = buffer.indexOf("\n");
    let start = 0;
    while (nl !== -1) {
      const line = buffer.slice(start, nl).trim();
      if (line) yield line;
      start = nl + 1;
      nl = buffer.indexOf("\n", start);
    }
    buffer = buffer.slice(start);
  }
  buffer += decoder.decode();
  if (buffer.trim()) yield buffer.trim();
}

/** Parses an /api/chat NDJSON stream into canonical StreamEvents. */
export async function* parseOllamaChatStream(
  body: AsyncIterable<Uint8Array | string>,
  options: { model: string; provider?: string | undefined },
): AsyncGenerator<StreamEvent, void, unknown> {
  const provider = options.provider ?? "ollama";
  let started = false;
  let done = false;
  let text = "";
  let thinking = "";
  let stopReason: StopReason = "end_turn";
  let usage: Usage | undefined;
  const calls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];

  for await (const line of ndjsonLines(body)) {
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (typeof chunk.error === "string") {
      throw classifyProviderError(
        { status: ollamaErrorStatus(chunk.error), message: chunk.error },
        {
          provider,
          model: options.model,
        },
      );
    }
    if (!started) {
      started = true;
      yield { type: "start", model: typeof chunk.model === "string" ? chunk.model : options.model };
    }
    const message = chunk.message as Record<string, unknown> | undefined;
    if (message) {
      if (typeof message.thinking === "string" && message.thinking.length > 0) {
        thinking += message.thinking;
        yield { type: "reasoning.delta", text: message.thinking };
      }
      if (typeof message.content === "string" && message.content.length > 0) {
        text += message.content;
        yield { type: "text.delta", text: message.content };
      }
      if (Array.isArray(message.tool_calls)) {
        for (const tc of message.tool_calls as Array<Record<string, unknown>>) {
          const fn = tc.function as Record<string, unknown> | undefined;
          if (!fn || typeof fn.name !== "string") continue;
          const rawArgs = fn.arguments;
          const args =
            typeof rawArgs === "string"
              ? parseArgs(rawArgs)
              : rawArgs && typeof rawArgs === "object"
                ? (rawArgs as Record<string, unknown>)
                : {};
          const index = calls.length;
          // Ollama sends no call ids: generate one per call.
          const id = typeof tc.id === "string" ? tc.id : generateId("call");
          calls.push({ id, name: fn.name, args });
          const json = JSON.stringify(args);
          yield { type: "tool_call.start", index, id, name: fn.name };
          yield { type: "tool_call.args.delta", index, json };
          yield { type: "tool_call.end", index, args, argsRaw: json, valid: true };
        }
      }
    }
    if (chunk.done === true) {
      done = true;
      const reason = chunk.done_reason;
      if (reason === "length") stopReason = "max_tokens";
      usage = {
        inputTokens: typeof chunk.prompt_eval_count === "number" ? chunk.prompt_eval_count : 0,
        outputTokens: typeof chunk.eval_count === "number" ? chunk.eval_count : 0,
      };
      break;
    }
  }

  if (!done) throw streamTruncatedError(provider);
  if (usage) yield { type: "usage", usage };

  const content: ContentBlock[] = [];
  if (thinking) {
    const block = {
      type: "reasoning" as const,
      text: thinking,
      provider: "ollama",
      model: options.model,
    };
    yield { type: "reasoning.done", block };
    content.push(block);
  }
  if (text) content.push({ type: "text", text });
  for (const c of calls) content.push({ type: "tool_call", id: c.id, name: c.name, args: c.args });

  const message: Message = { id: generateEventId(), role: "assistant", content };
  yield {
    type: "end",
    stopReason: calls.length > 0 && stopReason === "end_turn" ? "tool_use" : stopReason,
    message,
  };
}
