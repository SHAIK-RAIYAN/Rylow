import { createRylowError, ErrorCode, normalizeModelInfo, rylowUserAgent } from "@rylow/protocol";
import { PROVIDER_ENV_VARS } from "./auth/credentials.js";
import { ModelCatalog } from "./catalog/catalog.js";
import {
  buildAnthropicRequest,
  parseAnthropicError,
  parseAnthropicStream,
} from "./codecs/anthropic-messages.js";
import { buildGeminiRequest, parseGeminiError, parseGeminiStream } from "./codecs/google-genai.js";
import {
  buildOllamaChatRequest,
  DEFAULT_OLLAMA_NUM_CTX,
  parseOllamaChatStream,
} from "./codecs/ollama-native.js";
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
import { remapToolCallIdsAlnum9 } from "./convert.js";
import { firstServedModel, ollamaHost } from "./discovery.js";
import { RequestGuard, withRetryAfter } from "./http-guard.js";
import { priceUsage } from "./meter.js";
import { cleanModelId } from "./model-id.js";
import { getRequestPerf } from "./perf-context.js";
import { defaultRegistry, type ProviderRegistry, type ResolvedProvider } from "./registry.js";
import type { ModelClient, NormalizedRequest, StreamEvent } from "./types.js";

/**
 * Constructs an honest, non-spoofed Rylow User-Agent header (PROVIDER_ADAPTERS §1 F8).
 */
export function getRylowUserAgent(): string {
  return rylowUserAgent();
}

export { cleanModelId } from "./model-id.js";

/** True when an error body says the model (not the endpoint) does not exist. */
export function isModelNotFound(bodyText: string): boolean {
  try {
    const parsed = JSON.parse(bodyText) as { error?: { code?: unknown; type?: unknown } } | null;
    const code = parsed?.error?.code ?? parsed?.error?.type;
    if (code === "model_not_found") return true;
  } catch {
    // Not JSON: fall through to the text check.
  }
  return /model_not_found/i.test(bodyText);
}

export interface HttpModelClientOptions {
  resolvedProvider: ResolvedProvider;
  fetchFn?: typeof fetch | undefined;
  /**
   * Provider-native model id to send on the wire. When omitted, the provider
   * prefix is stripped from `req.model.id` with {@link cleanModelId}.
   */
  modelId?: string | undefined;
  onFallback?: ((fromFamily: string, toFamily: string, reason: string) => void) | undefined;
  /** Max wait for response headers (default 30s; settings network.connectTimeoutMs). */
  connectTimeoutMs?: number | undefined;
  /** Max wait for first body chunk after headers (default 30s hosted / 120s local). */
  firstChunkTimeoutMs?: number | undefined;
  /** Max silence between stream chunks (default 120s; settings network.idleTimeoutMs). */
  idleTimeoutMs?: number | undefined;
  /** Optional overall request deadline covering headers + stream. */
  requestTimeoutMs?: number | undefined;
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

  const makeBaseHeaders = (): Record<string, string> => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": getRylowUserAgent(),
      ...resolvedProvider.headers,
    };
    if (resolvedProvider.apiKey) {
      if (def.authType === "bearer" || def.authType === "none") {
        headers.Authorization = `Bearer ${resolvedProvider.apiKey}`;
      } else if (def.authType === "header") {
        headers[def.authHeader ?? "x-api-key"] = resolvedProvider.apiKey;
      }
    }
    return headers;
  };

  const client: ModelClient = {
    async *stream(req: NormalizedRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      const baseHeaders = makeBaseHeaders();

      // Prepare wire request with provider prefix stripped (e.g. google/gemini-2.5-flash -> gemini-2.5-flash)
      const targetModelId = options.modelId ?? cleanModelId(req.model.id, def.id);
      const wireReq: NormalizedRequest = {
        ...req,
        ...(quirks.toolCallIdsAlnum9 ? { messages: remapToolCallIdsAlnum9(req.messages) } : {}),
        model: {
          ...req.model,
          id: targetModelId,
        },
      };

      const isLocalProvider =
        Boolean(def.ollamaNative) ||
        def.id === "ollama" ||
        def.id === "llamacpp" ||
        def.id === "vllm" ||
        def.id === "lmstudio" ||
        def.authType === "none";
      const perf = getRequestPerf(req);
      perf?.setMeta("provider", def.id);
      perf?.setMeta("model", req.model.id);

      const guard = new RequestGuard({
        provider: def.id,
        signal,
        connectTimeoutMs: options.connectTimeoutMs,
        firstChunkTimeoutMs: options.firstChunkTimeoutMs,
        idleTimeoutMs: options.idleTimeoutMs,
        totalTimeoutMs: options.requestTimeoutMs,
        isLocal: isLocalProvider,
        perf,
      });
      const post = (url: string, headers: Record<string, string>, payload: unknown) =>
        guard.fetch(fetchFn, url, { method: "POST", headers, body: JSON.stringify(payload) });
      const body = (res: Response) =>
        guard.watch(res.body as unknown as AsyncIterable<Uint8Array | string>);

      // Case 1: openai-responses with chat fallback
      if (def.family === "openai-responses") {
        const responsesUrl = `${def.baseUrl.replace(/\/+$/, "")}/responses`;
        const payload = buildOpenAIResponsesRequest(wireReq, quirks);

        const res = await post(responsesUrl, baseHeaders, payload);

        if (!res.ok) {
          const bodyText = await res.text();

          // Fall back to Chat Completions only when /responses itself is missing
          // (404 that is not a model_not_found error): a missing model would
          // fail on Chat Completions too, and the real error must surface.
          if (
            res.status === 404 &&
            def.fallbackFamily === "openai-chat" &&
            !isModelNotFound(bodyText)
          ) {
            onFallback?.(
              "openai-responses",
              "openai-chat",
              "Responses endpoint returned 404; falling back to Chat Completions",
            );

            const chatUrl = `${def.baseUrl.replace(/\/+$/, "")}/chat/completions`;
            const chatPayload = buildOpenAIChatRequest(wireReq, quirks);

            const fallbackRes = await post(chatUrl, baseHeaders, chatPayload);

            if (!fallbackRes.ok) {
              const fallbackBody = await fallbackRes.text();
              throw withRetryAfter(
                parseOpenAIChatError(fallbackRes.status, fallbackBody, def.id),
                fallbackRes.headers,
                fallbackBody,
              );
            }

            if (!fallbackRes.body) {
              throw new Error("Chat Completions fallback returned empty response body");
            }

            yield* parseOpenAIChatStream(body(fallbackRes), {
              model: targetModelId,
              provider: def.id,
              quirks,
            });
            return;
          }

          throw withRetryAfter(parseOpenAIResponsesError(res, bodyText), res.headers, bodyText);
        }

        if (!res.body) {
          throw new Error("Responses API returned empty response body");
        }

        yield* parseOpenAIResponsesStream(body(res), {
          model: targetModelId,
          provider: def.id,
          quirks,
        });
        return;
      }

      // Case 2a: Ollama native /api/chat (sets num_ctx; /v1 cannot). Falls back
      // to the OpenAI-compatible /v1 path when /api/chat itself is missing.
      if (def.ollamaNative && def.family === "openai-chat") {
        const chatUrl = `${ollamaHost(def.baseUrl)}/api/chat`;
        const payload = buildOllamaChatRequest(wireReq, def.numCtx ?? DEFAULT_OLLAMA_NUM_CTX);
        const res = await post(chatUrl, baseHeaders, payload);
        if (res.ok) {
          if (!res.body) throw new Error("Ollama /api/chat returned empty response body");
          yield* parseOllamaChatStream(body(res), { model: targetModelId, provider: def.id });
          return;
        }
        const bodyText = await res.text();
        // Ollama answers a missing model with 404 {"error":"model ... not found"}:
        // that is a real error. Any other 404 means the server has no /api/chat.
        if (!(res.status === 404 && !/model/i.test(bodyText))) {
          throw withRetryAfter(
            parseOpenAIChatError(res.status, bodyText, def.id),
            res.headers,
            bodyText,
          );
        }
        onFallback?.("ollama-native", "openai-chat", "/api/chat returned 404; using /v1");
      }

      // Case 2: openai-chat
      if (def.family === "openai-chat") {
        const chatUrl = `${def.baseUrl.replace(/\/+$/, "")}/chat/completions`;
        const payload = buildOpenAIChatRequest(wireReq, quirks);

        const res = await post(chatUrl, baseHeaders, payload);

        if (!res.ok) {
          const bodyText = await res.text();
          throw withRetryAfter(
            parseOpenAIChatError(res.status, bodyText, def.id),
            res.headers,
            bodyText,
          );
        }

        if (!res.body) {
          throw new Error("Chat Completions returned empty response body");
        }

        yield* parseOpenAIChatStream(body(res), {
          model: targetModelId,
          provider: def.id,
          quirks,
        });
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

        // Prompt caching is GA: no anthropic-beta header is needed.

        const res = await post(messagesUrl, anthropicHeaders, payload);

        if (!res.ok) {
          const bodyText = await res.text();
          throw withRetryAfter(parseAnthropicError(res, bodyText), res.headers, bodyText);
        }

        if (!res.body) {
          throw new Error("Anthropic Messages API returned empty response body");
        }

        yield* parseAnthropicStream(body(res), {
          model: targetModelId,
          provider: def.id,
          quirks,
        });
        return;
      }

      // Case 4: google-genai
      if (def.family === "google-genai") {
        const { urlPath, body: geminiBody } = buildGeminiRequest(wireReq, quirks);
        const googleUrl = `${def.baseUrl.replace(/\/+$/, "")}${urlPath}`;

        const res = await post(googleUrl, baseHeaders, geminiBody);

        if (!res.ok) {
          const bodyText = await res.text();
          throw withRetryAfter(parseGeminiError(res.status, bodyText), res.headers, bodyText);
        }

        if (!res.body) {
          throw new Error("Google GenAI API returned empty response body");
        }

        yield* parseGeminiStream(body(res), {
          model: targetModelId,
          quirks,
        });
        return;
      }

      throw new Error(`Protocol family '${def.family}' is not supported yet`);
    },
  };

  // Anthropic and Gemini offer free token-count endpoints; other families have none Rylow can call.
  if (def.family === "anthropic-messages") {
    client.countTokens = async (req: NormalizedRequest): Promise<number> => {
      const targetModelId = options.modelId ?? cleanModelId(req.model.id, def.id);
      const { model, messages, system, tools, tool_choice, thinking } = buildAnthropicRequest(
        { ...req, model: { ...req.model, id: targetModelId } },
        quirks,
      );
      const res = await fetchFn(`${def.baseUrl.replace(/\/+$/, "")}/messages/count_tokens`, {
        method: "POST",
        headers: { ...makeBaseHeaders(), "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model,
          messages,
          ...(system ? { system } : {}),
          ...(tools ? { tools, ...(tool_choice ? { tool_choice } : {}) } : {}),
          ...(thinking ? { thinking } : {}),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        const bodyText = await res.text();
        throw withRetryAfter(parseAnthropicError(res, bodyText), res.headers, bodyText);
      }
      const json = (await res.json()) as { input_tokens?: unknown };
      if (typeof json.input_tokens !== "number") {
        throw new Error("count_tokens returned no input_tokens");
      }
      return json.input_tokens;
    };
  }

  // Gemini: models/{id}:countTokens takes the same pieces as a generate request.
  if (def.family === "google-genai") {
    client.countTokens = async (req: NormalizedRequest): Promise<number> => {
      const targetModelId = options.modelId ?? cleanModelId(req.model.id, def.id);
      const { body } = buildGeminiRequest(
        { ...req, model: { ...req.model, id: targetModelId } },
        quirks,
      );
      const { contents, systemInstruction, tools, toolConfig } = body;
      const res = await fetchFn(
        `${def.baseUrl.replace(/\/+$/, "")}/models/${targetModelId}:countTokens`,
        {
          method: "POST",
          headers: makeBaseHeaders(),
          body: JSON.stringify({
            generateContentRequest: {
              model: `models/${targetModelId}`,
              contents,
              ...(systemInstruction ? { systemInstruction } : {}),
              ...(tools ? { tools } : {}),
              ...(toolConfig ? { toolConfig } : {}),
            },
          }),
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!res.ok) {
        const bodyText = await res.text();
        throw withRetryAfter(parseGeminiError(res.status, bodyText), res.headers, bodyText);
      }
      const json = (await res.json()) as { totalTokens?: unknown };
      if (typeof json.totalTokens !== "number") {
        throw new Error("countTokens returned no totalTokens");
      }
      return json.totalTokens;
    };
  }

  return client;
}

export interface AutoModelClientOptions {
  registry?: ProviderRegistry | undefined;
  catalog?: ModelCatalog | undefined;
  fetchFn?: typeof fetch | undefined;
  /** Max wait for response headers (default 30s). */
  connectTimeoutMs?: number | undefined;
  /** Max wait for first body chunk after headers (default 30s hosted / 120s local). */
  firstChunkTimeoutMs?: number | undefined;
  /** Max silence between stream chunks (default 120s). */
  idleTimeoutMs?: number | undefined;
  /** Optional overall request deadline covering headers + stream. */
  requestTimeoutMs?: number | undefined;
  /** Prompt cache lifetime for Anthropic requests (settings cache.anthropicTtl; default 5m). */
  anthropicCacheTtl?: "5m" | "1h" | undefined;
}

/**
 * Creates an intelligent auto-resolving ModelClient that dynamically resolves
 * the appropriate provider and credentials for any model request. Missing
 * credentials throw PROVIDER_AUTH_MISSING (class "auth"); an unreachable local
 * server throws UNAVAILABLE.
 */
export function createAutoModelClient(options: AutoModelClientOptions = {}): ModelClient {
  const registry = options.registry ?? defaultRegistry;
  const catalog = options.catalog ?? new ModelCatalog();
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  /** Resolves provider, credentials and the provider-native model id of a request. */
  const prepare = async (req: NormalizedRequest) => {
    const modelRef = req.model.id;
    let providerId: string | undefined;
    // Provider-native model id sent on the wire. Only a registered provider
    // prefix is stripped; any other slashes belong to the model id
    // (e.g. "hf.co/user/model:Q4", "accounts/fireworks/models/x").
    let nativeModelId = modelRef;

    const slashIdx = modelRef.indexOf("/");
    const prefix = slashIdx > 0 ? modelRef.slice(0, slashIdx).toLowerCase() : undefined;
    if (prefix && registry.has(prefix)) {
      providerId = prefix === "gemini" ? "google" : prefix;
      nativeModelId = modelRef.slice(slashIdx + 1);
    } else {
      // A bare id ("gpt-6.2-sol", "kimi-k3.1-pro") is looked up in the
      // catalog first; prefix heuristics are only a fallback.
      const mInfo = catalog.getModel(modelRef) ?? catalog.findByBareId(modelRef);
      if (mInfo?.provider) {
        providerId = mInfo.provider;
      } else if (modelRef.startsWith("claude")) {
        providerId = "anthropic";
      } else if (/^(gpt|o\d|codex)/.test(modelRef)) {
        providerId = "openai";
      } else if (modelRef.startsWith("kimi") || modelRef.startsWith("moonshot")) {
        providerId = "moonshot";
      } else if (modelRef.startsWith("glm")) {
        providerId = "zai";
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
      // An Ollama tag ("qwen2.5-coder:7b", "gpt-oss:20b") is local whatever its name starts with.
      if (modelRef.includes(":") && !mInfo?.provider) providerId = "ollama";
    }

    // Async resolution also reads keys saved to the OS keychain or
    // ~/.rylow/credentials.json (via /login, onboarding, `rylow auth login`).
    const resolved = await registry.resolveProviderAsync(providerId);
    const def = registry.get(providerId ?? "");
    // Keyless providers (local servers, custom LAN endpoints) declare authType "none".
    const isLocal =
      providerId === "ollama" ||
      providerId === "llamacpp" ||
      providerId === "vllm" ||
      providerId === "lmstudio" ||
      def?.authType === "none";
    const provName = def?.name ?? providerId ?? "AI";

    // Missing credentials are an error, never an assistant answer: the loop must
    // stop with a failure and headless must exit non-zero.
    if (!resolved || (!resolved.apiKey && !isLocal)) {
      const envName =
        def?.apiKeyEnv ?? PROVIDER_ENV_VARS[providerId]?.[0] ?? "the provider's API key variable";
      throw createRylowError({
        code: ErrorCode.PROVIDER_AUTH_MISSING,
        class: "auth",
        retryable: false,
        userMessage: `No API key for ${providerId}. Run "rylow auth login ${providerId}" or set ${envName}.`,
        hint: `In the TUI, run /login ${providerId} or switch models with /model.`,
        cause: { message: `No credentials found for ${provName}`, provider: providerId },
      });
    }

    // Local servers have no fixed default model: "default" (or nothing) means
    // the first model the server reports.
    if (isLocal && (nativeModelId === "" || nativeModelId === "default")) {
      const served = await firstServedModel(resolved.def, fetchFn, resolved.headers).catch(
        () => undefined,
      );
      if (!served) {
        throw createRylowError({
          code: ErrorCode.UNAVAILABLE,
          class: "provider",
          retryable: false,
          userMessage: `No model is loaded on the local ${provName} server at ${resolved.def.baseUrl}.`,
          hint: "Load a model on the server, then pick it with /model.",
          cause: { message: "models endpoint listed no models", provider: providerId },
        });
      }
      nativeModelId = served;
    }

    return { providerId, resolved, nativeModelId, isLocal, provName };
  };

  return {
    async *stream(req: NormalizedRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      const { providerId, resolved, nativeModelId, isLocal, provName } = await prepare(req);

      const client = createHttpModelClient({
        resolvedProvider: resolved,
        fetchFn,
        modelId: nativeModelId,
        connectTimeoutMs: options.connectTimeoutMs,
        firstChunkTimeoutMs: options.firstChunkTimeoutMs,
        idleTimeoutMs: options.idleTimeoutMs,
        requestTimeoutMs: options.requestTimeoutMs,
      });

      // Prices each usage event from the catalog (undefined when unpriced).
      const catalogEntry = catalog.getModel(`${providerId}/${nativeModelId}`);
      const pricedModel =
        catalogEntry ??
        (isLocal ? normalizeModelInfo({ provider: providerId, id: nativeModelId }) : undefined);

      const wireReq: NormalizedRequest =
        options.anthropicCacheTtl === "1h" && resolved.def.family === "anthropic-messages"
          ? { ...req, providerOptions: { ...req.providerOptions, anthropicCacheTtl: "1h" } }
          : req;

      try {
        for await (const ev of client.stream(wireReq, signal)) {
          if (ev.type === "usage" && ev.usage.costUsd === undefined) {
            const { costUsd, costSource } = priceUsage(pricedModel, ev.usage, resolved.def.family);
            yield {
              type: "usage",
              usage: {
                ...ev.usage,
                ...(costUsd !== undefined ? { costUsd } : {}),
                costSource,
              },
            };
            continue;
          }
          yield ev;
        }
      } catch (err) {
        const errorMsg = (err as Error).message;
        if (isLocal && (errorMsg.includes("ECONNREFUSED") || errorMsg.includes("fetch failed"))) {
          // Same rule as missing credentials: an unreachable server is an error.
          throw createRylowError({
            code: ErrorCode.UNAVAILABLE,
            class: "provider",
            retryable: false,
            userMessage: `Cannot connect to local ${provName} server at ${resolved.def.baseUrl}.`,
            hint: `Ensure the local server is running (e.g. 'ollama serve' or 'ollama run ${nativeModelId}').`,
            cause: { message: errorMsg, provider: providerId },
          });
        }
        throw err;
      }
    },
    async countTokens(req: NormalizedRequest): Promise<number> {
      const { resolved, nativeModelId } = await prepare(req);
      const inner = createHttpModelClient({
        resolvedProvider: resolved,
        fetchFn,
        modelId: nativeModelId,
      });
      if (!inner.countTokens) {
        throw createRylowError({
          code: ErrorCode.UNAVAILABLE,
          class: "provider",
          retryable: false,
          userMessage: `${resolved.def.name} has no token counting endpoint.`,
        });
      }
      return inner.countTokens(req);
    },
  };
}
