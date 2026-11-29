import { createRylowError, ErrorCode, RylowError, rylowUserAgent } from "@rylow/protocol";
import { ModelCatalog } from "./catalog/catalog.js";
import {
  buildAnthropicRequest,
  parseAnthropicError,
  parseAnthropicStream,
} from "./codecs/anthropic-messages.js";
import { buildGeminiRequest, parseGeminiError, parseGeminiStream } from "./codecs/google-genai.js";
import {
  buildOpenAIChatRequest,
  parseOpenAIChatError,
  parseOpenAIChatStream,
} from "./codecs/openai-chat.js";
import {
  buildOpenAIResponsesRequest,
  parseOpenAIResponsesError,
  parseOpenAIResponsesStream,
} from "./codecs/openai-responses.js";
import { defaultRegistry, type ProviderRegistry, type ResolvedProvider } from "./registry.js";
import type { ModelClient, NormalizedRequest, StreamEvent } from "./types.js";

/**
 * Constructs an honest, non-spoofed Rylow User-Agent header (PROVIDER_ADAPTERS §1 F8).
 */
export function getRylowUserAgent(): string {
  return rylowUserAgent();
}

export function cleanModelId(modelId: string, providerId?: string): string {
  if (providerId && modelId.startsWith(`${providerId}/`)) {
    return modelId.slice(providerId.length + 1);
  }
  const i = modelId.indexOf("/");
  return i >= 0 ? modelId.slice(i + 1) : modelId;
}

/**
 * Computes retry-after seconds from response headers or Gemini body details.
 * Order of precedence:
 * 1. header retry-after-ms ÷ 1000
 * 2. header retry-after (seconds or HTTP date)
 * 3. Gemini JSON error.details[].retryDelay (e.g. "36s")
 */
export function computeRetryAfterSec(
  headers: Headers | Record<string, string> | undefined,
  bodyText?: string,
): number | undefined {
  if (headers) {
    const getHeader = (name: string): string | null => {
      if (typeof (headers as Headers).get === "function") {
        return (headers as Headers).get(name);
      }
      const record = headers as Record<string, string>;
      for (const k of Object.keys(record)) {
        if (k.toLowerCase() === name.toLowerCase()) {
          return record[k] ?? null;
        }
      }
      return null;
    };

    // 1. retry-after-ms ÷ 1000
    const msHeader = getHeader("retry-after-ms");
    if (msHeader !== null && msHeader !== undefined && msHeader.trim() !== "") {
      const ms = parseFloat(msHeader);
      if (!Number.isNaN(ms) && ms >= 0) {
        return ms / 1000;
      }
    }

    // 2. retry-after (seconds or HTTP date)
    const afterHeader = getHeader("retry-after");
    if (afterHeader !== null && afterHeader !== undefined && afterHeader.trim() !== "") {
      const str = afterHeader.trim();
      if (/^\d+(\.\d+)?s?$/i.test(str)) {
        const sec = parseFloat(str.replace(/s$/i, ""));
        if (!Number.isNaN(sec) && sec >= 0) {
          return sec;
        }
      }
      const parsedDate = Date.parse(str);
      if (!Number.isNaN(parsedDate)) {
        const diffMs = parsedDate - Date.now();
        return Math.max(0, diffMs / 1000);
      }
    }
  }

  // 3. Gemini JSON error.details[].retryDelay (for example "36s")
  if (bodyText) {
    try {
      const parsed = JSON.parse(bodyText) as Record<string, unknown>;
      const err = parsed.error as Record<string, unknown> | undefined;
      const details = err?.details;
      if (Array.isArray(details)) {
        for (const d of details) {
          if (typeof d === "object" && d !== null) {
            const detail = d as Record<string, unknown>;
            if (typeof detail.retryDelay === "string") {
              const str = detail.retryDelay.trim();
              if (/^\d+(\.\d+)?s?$/i.test(str)) {
                const sec = parseFloat(str.replace(/s$/i, ""));
                if (!Number.isNaN(sec) && sec >= 0) {
                  return sec;
                }
              }
            }
          }
        }
      }
    } catch {
      // not JSON
    }
  }

  return undefined;
}

/**
 * Wraps an async iterable with an idle watchdog timer that resets on every received chunk.
 * If no chunk arrives within idleTimeoutMs, aborts and throws a retryable PROVIDER_STREAM_IDLE error.
 */
export async function* withIdleTimeout<T>(
  source: AsyncIterable<T> | Iterable<T>,
  idleTimeoutMs: number,
  signal?: AbortSignal,
): AsyncIterable<T> {
  const iterator =
    Symbol.asyncIterator in source
      ? (source as AsyncIterable<T>)[Symbol.asyncIterator]()
      : (source as Iterable<T>)[Symbol.iterator]();

  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    while (true) {
      if (signal?.aborted) {
        throw createRylowError({
          code: ErrorCode.CANCELLED,
          class: "internal",
          userMessage: "Operation cancelled by user",
          retryable: false,
        });
      }

      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            createRylowError({
              code: ErrorCode.PROVIDER_STREAM_IDLE,
              class: "provider",
              retryable: true,
              userMessage: `Provider stream idle for ${Math.round(idleTimeoutMs / 1000)}s without data (PROVIDER_STREAM_IDLE).`,
              audience: "user",
            }),
          );
        }, idleTimeoutMs);
      });

      const nextPromise = Promise.resolve(iterator.next());

      let abortListener: (() => void) | undefined;
      const abortPromise = signal
        ? new Promise<never>((_, reject) => {
            abortListener = () => {
              reject(
                createRylowError({
                  code: ErrorCode.CANCELLED,
                  class: "internal",
                  userMessage: "Operation cancelled by user",
                  retryable: false,
                }),
              );
            };
            signal.addEventListener("abort", abortListener, { once: true });
          })
        : null;

      try {
        const promises: Promise<IteratorResult<T>>[] = [nextPromise, timeoutPromise];
        if (abortPromise) promises.push(abortPromise);

        const result = await Promise.race(promises);
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }

        if (result.done) {
          break;
        }
        yield result.value;
      } finally {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        if (signal && abortListener) {
          signal.removeEventListener("abort", abortListener);
        }
      }
    }
  } finally {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (typeof (iterator as AsyncIterator<T>).return === "function") {
      try {
        void (iterator as AsyncIterator<T>).return?.();
      } catch {
        // ignore return errors
      }
    }
  }
}

export interface HttpModelClientOptions {
  resolvedProvider: ResolvedProvider;
  fetchFn?: typeof fetch | undefined;
  onFallback?: ((fromFamily: string, toFamily: string, reason: string) => void) | undefined;
  connectTimeoutMs?: number | undefined;
  idleTimeoutMs?: number | undefined;
}

/**
 * Creates an HTTP ModelClient that streams from the provider's endpoint,
 * with automatic fallback (e.g. openai-responses -> openai-chat on 404).
 */
export function createHttpModelClient(options: HttpModelClientOptions): ModelClient {
  const { resolvedProvider, onFallback } = options;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const def = resolvedProvider.def;
  const quirks = def.quirks ?? {};
  const connectTimeoutMs = options.connectTimeoutMs ?? 30000;
  const idleTimeoutMs = options.idleTimeoutMs ?? 120000;

  const doFetch = async (
    url: string,
    init: RequestInit,
    userSignal?: AbortSignal,
  ): Promise<Response> => {
    const abortCtrl = new AbortController();
    let connectTimer: ReturnType<typeof setTimeout> | undefined;
    const connectTimeoutPromise = new Promise<never>((_, reject) => {
      connectTimer = setTimeout(() => {
        abortCtrl.abort();
        reject(
          createRylowError({
            code: ErrorCode.PROVIDER_RETRYABLE,
            class: "provider",
            retryable: true,
            userMessage: `Connection to ${def.name ?? def.id} timed out after ${Math.round(connectTimeoutMs / 1000)}s (PROVIDER_TIMEOUT)`,
            audience: "user",
          }),
        );
      }, connectTimeoutMs);
    });

    const signals: AbortSignal[] = [abortCtrl.signal];
    if (userSignal) signals.push(userSignal);
    const connectSignal = AbortSignal.any(signals);

    try {
      const res = await Promise.race([
        fetchFn(url, { ...init, signal: connectSignal }),
        connectTimeoutPromise,
      ]);
      return res;
    } catch (err: unknown) {
      if (userSignal?.aborted) {
        throw err;
      }
      if (abortCtrl.signal.aborted) {
        throw createRylowError({
          code: ErrorCode.PROVIDER_RETRYABLE,
          class: "provider",
          retryable: true,
          userMessage: `Connection to ${def.name ?? def.id} timed out after ${Math.round(connectTimeoutMs / 1000)}s (PROVIDER_TIMEOUT)`,
          audience: "user",
        });
      }
      throw err;
    } finally {
      if (connectTimer) {
        clearTimeout(connectTimer);
      }
    }
  };

  return {
    async *stream(req: NormalizedRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      const baseHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        "User-Agent": getRylowUserAgent(),
        ...resolvedProvider.headers,
      };

      if (resolvedProvider.apiKey) {
        if (def.authType === "bearer") {
          baseHeaders.Authorization = `Bearer ${resolvedProvider.apiKey}`;
        } else if (def.authType === "header") {
          baseHeaders[def.authHeader ?? "x-api-key"] = resolvedProvider.apiKey;
        }
      }

      // Prepare wire request with provider prefix stripped (e.g. google/gemini-2.5-flash -> gemini-2.5-flash)
      const targetModelId = cleanModelId(req.model.id, def.id);
      const wireReq: NormalizedRequest = {
        ...req,
        model: {
          ...req.model,
          id: targetModelId,
        },
      };

      // Case 1: openai-responses with chat fallback
      if (def.family === "openai-responses") {
        const responsesUrl = `${def.baseUrl.replace(/\/+$/, "")}/responses`;
        const payload = buildOpenAIResponsesRequest(wireReq, quirks);

        const init: RequestInit = {
          method: "POST",
          headers: baseHeaders,
          body: JSON.stringify(payload),
        };
        const res = await doFetch(responsesUrl, init, signal);

        if (!res.ok) {
          const bodyText = await res.text();

          // Check if fallback to openai-chat applies (e.g. 404 Not Found on /responses)
          if (res.status === 404 && def.fallbackFamily === "openai-chat") {
            onFallback?.(
              "openai-responses",
              "openai-chat",
              "Responses endpoint returned 404; falling back to Chat Completions",
            );

            const chatUrl = `${def.baseUrl.replace(/\/+$/, "")}/chat/completions`;
            const chatPayload = buildOpenAIChatRequest(wireReq, quirks);

            const fallbackRes = await doFetch(
              chatUrl,
              {
                method: "POST",
                headers: baseHeaders,
                body: JSON.stringify(chatPayload),
              },
              signal,
            );

            if (!fallbackRes.ok) {
              const fallbackBody = await fallbackRes.text();
              const retryAfterSec = computeRetryAfterSec(fallbackRes.headers, fallbackBody);
              const err = parseOpenAIChatError(fallbackRes.status, fallbackBody);
              if (retryAfterSec !== undefined) {
                (err as unknown as { retryAfter: number }).retryAfter = retryAfterSec;
              }
              throw err;
            }

            if (!fallbackRes.body) {
              throw new Error("Chat Completions fallback returned empty response body");
            }

            yield* parseOpenAIChatStream(
              withIdleTimeout(
                fallbackRes.body as unknown as AsyncIterable<Uint8Array | string>,
                idleTimeoutMs,
                signal,
              ),
              {
                model: req.model.id,
                quirks,
              },
            );
            return;
          }

          const retryAfterSec = computeRetryAfterSec(res.headers, bodyText);
          const err = parseOpenAIResponsesError(res, bodyText);
          if (retryAfterSec !== undefined) {
            (err as unknown as { retryAfter: number }).retryAfter = retryAfterSec;
          }
          throw err;
        }

        if (!res.body) {
          throw new Error("Responses API returned empty response body");
        }

        yield* parseOpenAIResponsesStream(
          withIdleTimeout(
            res.body as unknown as AsyncIterable<Uint8Array | string>,
            idleTimeoutMs,
            signal,
          ),
          {
            model: req.model.id,
            provider: def.id,
            quirks,
          },
        );
        return;
      }

      // Case 2: openai-chat
      if (def.family === "openai-chat") {
        const chatUrl = `${def.baseUrl.replace(/\/+$/, "")}/chat/completions`;
        const payload = buildOpenAIChatRequest(wireReq, quirks);

        const res = await doFetch(
          chatUrl,
          {
            method: "POST",
            headers: baseHeaders,
            body: JSON.stringify(payload),
          },
          signal,
        );

        if (!res.ok) {
          const bodyText = await res.text();
          const retryAfterSec = computeRetryAfterSec(res.headers, bodyText);
          const err = parseOpenAIChatError(res.status, bodyText);
          if (retryAfterSec !== undefined) {
            (err as unknown as { retryAfter: number }).retryAfter = retryAfterSec;
          }
          throw err;
        }

        if (!res.body) {
          throw new Error("Chat Completions returned empty response body");
        }

        yield* parseOpenAIChatStream(
          withIdleTimeout(
            res.body as unknown as AsyncIterable<Uint8Array | string>,
            idleTimeoutMs,
            signal,
          ),
          {
            model: req.model.id,
            quirks,
          },
        );
        return;
      }

      // Case 3: anthropic-messages
      if (def.family === "anthropic-messages") {
        const messagesUrl = `${def.baseUrl.replace(/\/+$/, "")}/messages`;
        const payload = buildAnthropicRequest(wireReq, quirks);

        const anthropicHeaders: Record<string, string> = {
          ...baseHeaders,
          "anthropic-version": "2023-06-01",
        };

        const hasPromptCaching =
          payload.system?.some((s) => s.cache_control) ||
          payload.tools?.some((t) => t.cache_control) ||
          payload.messages.some(
            (m) => Array.isArray(m.content) && m.content.some((b) => "cache_control" in b),
          );

        if (hasPromptCaching) {
          anthropicHeaders["anthropic-beta"] = "prompt-caching-2024-07-31";
        }

        const res = await doFetch(
          messagesUrl,
          {
            method: "POST",
            headers: anthropicHeaders,
            body: JSON.stringify(payload),
          },
          signal,
        );

        if (!res.ok) {
          const bodyText = await res.text();
          const retryAfterSec = computeRetryAfterSec(res.headers, bodyText);
          const err = parseAnthropicError(res, bodyText);
          if (retryAfterSec !== undefined) {
            (err as unknown as { retryAfter: number }).retryAfter = retryAfterSec;
          }
          throw err;
        }

        if (!res.body) {
          throw new Error("Anthropic Messages API returned empty response body");
        }

        yield* parseAnthropicStream(
          withIdleTimeout(
            res.body as unknown as AsyncIterable<Uint8Array | string>,
            idleTimeoutMs,
            signal,
          ),
          {
            model: req.model.id,
            quirks,
          },
        );
        return;
      }

      // Case 4: google-genai
      if (def.family === "google-genai") {
        const { urlPath, body } = buildGeminiRequest(wireReq, quirks);
        const googleUrl = `${def.baseUrl.replace(/\/+$/, "")}${urlPath}`;

        const res = await doFetch(
          googleUrl,
          {
            method: "POST",
            headers: baseHeaders,
            body: JSON.stringify(body),
          },
          signal,
        );

        if (!res.ok) {
          const bodyText = await res.text();
          const retryAfterSec = computeRetryAfterSec(res.headers, bodyText);
          const err = parseGeminiError(res.status, bodyText);
          if (retryAfterSec !== undefined) {
            (err as unknown as { retryAfter: number }).retryAfter = retryAfterSec;
          }
          throw err;
        }

        if (!res.body) {
          throw new Error("Google GenAI API returned empty response body");
        }

        yield* parseGeminiStream(
          withIdleTimeout(
            res.body as unknown as AsyncIterable<Uint8Array | string>,
            idleTimeoutMs,
            signal,
          ),
          {
            model: req.model.id,
            quirks,
          },
        );
        return;
      }

      throw new Error(`Protocol family '${def.family}' is not supported yet`);
    },
  };
}

export interface AutoModelClientOptions {
  registry?: ProviderRegistry | undefined;
  catalog?: ModelCatalog | undefined;
  fetchFn?: typeof fetch | undefined;
  connectTimeoutMs?: number | undefined;
  idleTimeoutMs?: number | undefined;
}

/**
 * Creates an intelligent auto-resolving ModelClient that dynamically resolves
 * the appropriate provider and credentials for any model request, with graceful
 * notices when API keys are unconfigured.
 */
export function createAutoModelClient(options: AutoModelClientOptions = {}): ModelClient {
  const registry = options.registry ?? defaultRegistry;
  const catalog = options.catalog ?? new ModelCatalog();
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  return {
    async *stream(req: NormalizedRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      const modelRef = req.model.id;
      let providerId: string | undefined;

      if (modelRef.includes("/")) {
        const slashIdx = modelRef.indexOf("/");
        const candidate = modelRef.slice(0, slashIdx).toLowerCase();
        if (registry.has(candidate)) {
          providerId = candidate === "gemini" ? "google" : candidate;
        }
      }

      if (!providerId) {
        const mInfo = catalog.getModel(modelRef);
        if (mInfo?.provider) {
          providerId = mInfo.provider;
        } else if (modelRef.startsWith("claude")) {
          providerId = "anthropic";
        } else if (
          modelRef.startsWith("gpt") ||
          modelRef.startsWith("o1") ||
          modelRef.startsWith("o3")
        ) {
          providerId = "openai";
        } else if (modelRef.startsWith("gemini")) {
          providerId = "google";
        } else if (modelRef.startsWith("deepseek")) {
          providerId = "deepseek";
        } else if (modelRef.startsWith("qwen")) {
          providerId = "qwen";
        } else if (modelRef.startsWith("mistral")) {
          providerId = "mistral";
        } else if (modelRef.startsWith("grok")) {
          providerId = "xai";
        } else {
          providerId = "ollama";
        }
      }

      const resolved = await registry.resolveProviderAsync(providerId);
      const isLocal =
        providerId === "ollama" ||
        providerId === "llamacpp" ||
        providerId === "vllm" ||
        providerId === "lmstudio";

      const def = registry.get(providerId ?? "");
      const provName = def?.name ?? providerId ?? "AI";

      if (!resolved || (!resolved.apiKey && !isLocal)) {
        const envName = def?.apiKeyEnv ?? "API_KEY";
        const targetProvider = providerId ?? "unknown";

        throw new RylowError({
          code: ErrorCode.PROVIDER_AUTH_MISSING,
          class: "auth",
          retryable: false,
          userMessage: `No API key for ${targetProvider}. Run "rylow auth login ${targetProvider}" or set ${envName}. (PROVIDER_AUTH_MISSING)`,
          hint: `Run /login ${targetProvider}, or run "rylow auth login ${targetProvider}", or set ${envName}.`,
          audience: "user",
          cause: {
            code: ErrorCode.PROVIDER_AUTH_MISSING,
            provider: targetProvider,
            message: `Missing credentials for ${targetProvider} (model: ${modelRef})`,
          },
        });
      }

      const client = createHttpModelClient({
        resolvedProvider: resolved,
        fetchFn,
        connectTimeoutMs: options.connectTimeoutMs,
        idleTimeoutMs: options.idleTimeoutMs,
      });

      try {
        yield* client.stream(req, signal);
      } catch (err) {
        const errorMsg = (err as Error).message;
        if (isLocal && (errorMsg.includes("ECONNREFUSED") || errorMsg.includes("fetch failed"))) {
          yield { type: "start", model: modelRef };
          const localNotice =
            `Cannot connect to local ${provName} server at ${resolved.def.baseUrl}.\n` +
            `Ensure the local server is running (e.g. 'ollama serve' or 'ollama run ${cleanModelId(modelRef, providerId)}').`;
          yield { type: "text.delta", text: localNotice };
          yield {
            type: "end",
            stopReason: "error",
            message: {
              role: "assistant",
              content: [{ type: "text", text: localNotice }],
            },
          };
          return;
        }
        throw err;
      }
    },
  };
}
