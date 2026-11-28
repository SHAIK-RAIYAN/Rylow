import process from "node:process";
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
  const nodeVersion = process.version;
  const platform = process.platform;
  return `rylow/0.1.0-alpha.1 (${platform}; node/${nodeVersion})`;
}

export function cleanModelId(modelId: string, providerId?: string): string {
  if (providerId && modelId.startsWith(`${providerId}/`)) {
    return modelId.slice(providerId.length + 1);
  }
  const i = modelId.indexOf("/");
  return i >= 0 ? modelId.slice(i + 1) : modelId;
}

export interface HttpModelClientOptions {
  resolvedProvider: ResolvedProvider;
  fetchFn?: typeof fetch | undefined;
  onFallback?: ((fromFamily: string, toFamily: string, reason: string) => void) | undefined;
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
          ...(signal ? { signal } : {}),
        };
        const res = await fetchFn(responsesUrl, init);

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

            const fallbackRes = await fetchFn(chatUrl, {
              method: "POST",
              headers: baseHeaders,
              body: JSON.stringify(chatPayload),
              ...(signal ? { signal } : {}),
            });

            if (!fallbackRes.ok) {
              const fallbackBody = await fallbackRes.text();
              throw parseOpenAIChatError(fallbackRes.status, fallbackBody);
            }

            if (!fallbackRes.body) {
              throw new Error("Chat Completions fallback returned empty response body");
            }

            yield* parseOpenAIChatStream(
              fallbackRes.body as unknown as AsyncIterable<Uint8Array | string>,
              {
                model: req.model.id,
                quirks,
              },
            );
            return;
          }

          throw parseOpenAIResponsesError(res, bodyText);
        }

        if (!res.body) {
          throw new Error("Responses API returned empty response body");
        }

        yield* parseOpenAIResponsesStream(
          res.body as unknown as AsyncIterable<Uint8Array | string>,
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

        const res = await fetchFn(chatUrl, {
          method: "POST",
          headers: baseHeaders,
          body: JSON.stringify(payload),
          ...(signal ? { signal } : {}),
        });

        if (!res.ok) {
          const bodyText = await res.text();
          throw parseOpenAIChatError(res.status, bodyText);
        }

        if (!res.body) {
          throw new Error("Chat Completions returned empty response body");
        }

        yield* parseOpenAIChatStream(res.body as unknown as AsyncIterable<Uint8Array | string>, {
          model: req.model.id,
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

        const hasPromptCaching =
          payload.system?.some((s) => s.cache_control) ||
          payload.tools?.some((t) => t.cache_control) ||
          payload.messages.some(
            (m) => Array.isArray(m.content) && m.content.some((b) => "cache_control" in b),
          );

        if (hasPromptCaching) {
          anthropicHeaders["anthropic-beta"] = "prompt-caching-2024-07-31";
        }

        const res = await fetchFn(messagesUrl, {
          method: "POST",
          headers: anthropicHeaders,
          body: JSON.stringify(payload),
          ...(signal ? { signal } : {}),
        });

        if (!res.ok) {
          const bodyText = await res.text();
          throw parseAnthropicError(res, bodyText);
        }

        if (!res.body) {
          throw new Error("Anthropic Messages API returned empty response body");
        }

        yield* parseAnthropicStream(res.body as unknown as AsyncIterable<Uint8Array | string>, {
          model: req.model.id,
          quirks,
        });
        return;
      }

      // Case 4: google-genai
      if (def.family === "google-genai") {
        const { urlPath, body } = buildGeminiRequest(wireReq, quirks);
        const googleUrl = `${def.baseUrl.replace(/\/+$/, "")}${urlPath}`;

        const res = await fetchFn(googleUrl, {
          method: "POST",
          headers: baseHeaders,
          body: JSON.stringify(body),
          ...(signal ? { signal } : {}),
        });

        if (!res.ok) {
          const bodyText = await res.text();
          throw parseGeminiError(res.status, bodyText);
        }

        if (!res.body) {
          throw new Error("Google GenAI API returned empty response body");
        }

        yield* parseGeminiStream(res.body as unknown as AsyncIterable<Uint8Array | string>, {
          model: req.model.id,
          quirks,
        });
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

        yield { type: "start", model: modelRef };
        const msg =
          `No credentials found for ${provName} (model: ${modelRef}).\n\n` +
          `To use this model:\n` +
          `  1. Set ${envName} in your .env file or environment, or run /login\n` +
          `  2. Or switch to another model using /model <id> (e.g. /model google/gemini-2.5-flash)\n` +
          `  3. Or run a local model via Ollama (e.g. /model ollama/qwen2.5-coder:7b)`;
        yield { type: "text.delta", text: msg };
        yield {
          type: "end",
          stopReason: "end_turn",
          message: {
            role: "assistant",
            content: [{ type: "text", text: msg }],
          },
        };
        return;
      }

      const client = createHttpModelClient({
        resolvedProvider: resolved,
        fetchFn,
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
