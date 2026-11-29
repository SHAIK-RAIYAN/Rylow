import {
  type ContentBlock,
  createRylowError,
  ErrorCode,
  type Message,
  type RylowError,
} from "@rylow/protocol";
import { convertHistory } from "./convert.js";
import { calculateBackoffMs } from "./retry.js";
import type { ModelClient, NormalizedRequest, StreamEvent } from "./types.js";

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "message" in err && (err as { message: unknown }).message) {
    return String((err as { message: unknown }).message);
  }
  return String(err ?? "");
}

/**
 * Classifies an unknown error into the standard Rylow error taxonomy.
 * Normative reference: docs/blueprint/product/ERROR_TAXONOMY.md §3.1
 */
export function classifyProviderError(
  err: unknown,
  context?: { provider?: string | undefined; model?: string | undefined } | undefined,
): RylowError {
  if (err && typeof err === "object" && "code" in err && "class" in err && "userMessage" in err) {
    const existing = err as RylowError;
    return existing;
  }

  const rawMessage = extractErrorMessage(err);
  const lowerMsg = rawMessage.toLowerCase();

  // Extract HTTP status if present
  let status: number | undefined;
  let retryAfter: number | undefined;
  if (err && typeof err === "object") {
    if ("status" in err && typeof (err as { status: unknown }).status === "number") {
      status = (err as { status: number }).status;
    } else if (
      "statusCode" in err &&
      typeof (err as { statusCode: unknown }).statusCode === "number"
    ) {
      status = (err as { statusCode: number }).statusCode;
    } else if (
      "cause" in err &&
      typeof (err as { cause: { status?: unknown } }).cause === "object" &&
      (err as { cause: { status?: unknown } }).cause !== null &&
      typeof (err as { cause: { status?: unknown } }).cause.status === "number"
    ) {
      status = (err as { cause: { status: number } }).cause.status;
    }

    if ("retryAfter" in err) {
      const val = (err as { retryAfter: unknown }).retryAfter;
      if (typeof val === "number") {
        retryAfter = val;
      } else if (typeof val === "string") {
        const parsed = parseFloat(val);
        if (!Number.isNaN(parsed)) retryAfter = parsed;
      }
    }
  }

  // Extract code if present
  const rawCode =
    err && typeof err === "object" && "code" in err
      ? String((err as { code: unknown }).code)
      : undefined;

  // 1a. Missing API credentials
  if (
    rawCode === ErrorCode.PROVIDER_AUTH_MISSING ||
    lowerMsg.includes("provider_auth_missing") ||
    lowerMsg.includes("no api key for")
  ) {
    return createRylowError({
      code: ErrorCode.PROVIDER_AUTH_MISSING,
      class: "auth",
      retryable: false,
      userMessage:
        rawMessage ||
        `No API key configured for provider '${context?.provider ?? "unknown"}'. Run /login to configure your API key.`,
      detail: rawMessage,
      hint: `Run /login${context?.provider ? ` ${context.provider}` : ""} or set your provider API key env var.`,
      audience: "user",
      cause: {
        code: ErrorCode.PROVIDER_AUTH_MISSING,
        message: rawMessage,
        provider: context?.provider,
      },
    });
  }

  // 1. Authentication (401, 403)
  if (status === 401 || status === 403) {
    return createRylowError({
      code: ErrorCode.PROVIDER_AUTH,
      class: "auth",
      retryable: false,
      userMessage: `Authentication failed for provider${context?.provider ? ` '${context.provider}'` : ""}. Run /login to configure your API key.`,
      detail: rawMessage,
      audience: "user",
      cause: { status, message: rawMessage, provider: context?.provider },
      retryAfter,
    });
  }

  // 2. Quota / Credits (402, negative balance, insufficient credits, free-tier daily cap)
  if (
    status === 402 ||
    lowerMsg.includes("insufficient credits") ||
    lowerMsg.includes("negative balance") ||
    lowerMsg.includes("quota exceeded") ||
    lowerMsg.includes("daily cap") ||
    lowerMsg.includes("credit balance")
  ) {
    return createRylowError({
      code: ErrorCode.PROVIDER_QUOTA,
      class: "budget",
      retryable: false,
      userMessage: `Provider${context?.provider ? ` '${context.provider}'` : ""} credit balance or daily quota exhausted.`,
      detail: rawMessage,
      audience: "user",
      cause: { status, message: rawMessage, provider: context?.provider },
      retryAfter,
    });
  }

  // 3. Model Not Found (404)
  if (status === 404) {
    return createRylowError({
      code: ErrorCode.PROVIDER_MODEL_NOT_FOUND,
      class: "provider",
      retryable: false,
      userMessage: `Model${context?.model ? ` '${context.model}'` : ""} not found or not supported by provider${context?.provider ? ` '${context.provider}'` : ""}. Run 'rylow model refresh' or choose another model.`,
      detail: rawMessage,
      audience: "user",
      cause: { status, message: rawMessage, provider: context?.provider },
      retryAfter,
    });
  }

  // 4. Retryable Transient Errors (408, 409, 425, 429, 500, 502, 503, 504, 529, network resets)
  if (
    status === 408 ||
    status === 409 ||
    status === 425 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 529 ||
    lowerMsg.includes("overloaded") ||
    lowerMsg.includes("rate limit") ||
    lowerMsg.includes("too many requests") ||
    lowerMsg.includes("econnreset") ||
    lowerMsg.includes("etimedout") ||
    lowerMsg.includes("stream_idle") ||
    lowerMsg.includes("network reset")
  ) {
    const isRateLimit = status === 429 || lowerMsg.includes("rate limit");
    return createRylowError({
      code: ErrorCode.PROVIDER_RETRYABLE,
      class: "provider",
      retryable: true,
      userMessage: isRateLimit
        ? `Rate limit reached on provider${context?.provider ? ` '${context.provider}'` : ""}. Backing off...`
        : `Provider${context?.provider ? ` '${context.provider}'` : ""} is temporarily unavailable or overloaded (HTTP ${status ?? "network"}). Retrying...`,
      detail: rawMessage,
      audience: "user",
      cause: { status, message: rawMessage, provider: context?.provider },
      retryAfter,
    });
  }

  // 5. Context Overflow (400 context length)
  if (
    status === 400 &&
    (lowerMsg.includes("context length") ||
      lowerMsg.includes("maximum context") ||
      lowerMsg.includes("context window") ||
      lowerMsg.includes("tokens exceed") ||
      lowerMsg.includes("prompt is too long") ||
      lowerMsg.includes("too many tokens"))
  ) {
    return createRylowError({
      code: ErrorCode.CONTEXT_OVERFLOW,
      class: "context",
      retryable: false,
      userMessage: `Context window exceeded on model${context?.model ? ` '${context.model}'` : ""}. Requires compaction.`,
      detail: rawMessage,
      audience: "user",
      cause: { status, message: rawMessage, provider: context?.provider },
      retryAfter,
    });
  }

  // 6. Bad Request / Unsupported Parameter (400 param)
  if (
    status === 400 &&
    (lowerMsg.includes("unsupported") ||
      lowerMsg.includes("unknown") ||
      lowerMsg.includes("extra_forbidden") ||
      lowerMsg.includes("extra fields") ||
      lowerMsg.includes("not permitted") ||
      lowerMsg.includes("not supported") ||
      lowerMsg.includes("stop") ||
      lowerMsg.includes("presence_penalty") ||
      lowerMsg.includes("presencepenalty") ||
      lowerMsg.includes("frequency_penalty") ||
      lowerMsg.includes("frequencypenalty") ||
      lowerMsg.includes("temperature") ||
      lowerMsg.includes("top_p") ||
      lowerMsg.includes("reasoning_content"))
  ) {
    return createRylowError({
      code: ErrorCode.PROVIDER_REQUEST_PARAM,
      class: "provider",
      retryable: false,
      userMessage: `Provider rejected request due to unsupported parameter: ${rawMessage}`,
      detail: rawMessage,
      audience: "user",
      cause: { status, message: rawMessage, provider: context?.provider },
      retryAfter,
    });
  }

  // 7. General 400 Bad Request
  if (status === 400) {
    return createRylowError({
      code: ErrorCode.PROVIDER_REQUEST,
      class: "provider",
      retryable: false,
      userMessage: `Provider rejected request (HTTP 400): ${rawMessage}`,
      detail: rawMessage,
      audience: "both",
      cause: { status, message: rawMessage, provider: context?.provider },
    });
  }

  // 8. Refusal / Content Filter
  if (
    lowerMsg.includes("refusal") ||
    lowerMsg.includes("content_filter") ||
    lowerMsg.includes("safety check")
  ) {
    return createRylowError({
      code: ErrorCode.PROVIDER_REFUSAL,
      class: "provider",
      retryable: false,
      userMessage: `Generation was refused by provider safety or content filter: ${rawMessage}`,
      detail: rawMessage,
      audience: "both",
      cause: { status, message: rawMessage, provider: context?.provider },
    });
  }

  // 9. Stream parse error
  if (lowerMsg.includes("malformed sse") || lowerMsg.includes("stream parse")) {
    return createRylowError({
      code: ErrorCode.PROVIDER_STREAM_PARSE,
      class: "provider",
      retryable: true,
      userMessage: "Malformed SSE stream or JSON frame received from provider.",
      detail: rawMessage,
      audience: "user",
      cause: { status, message: rawMessage, provider: context?.provider },
      retryAfter,
    });
  }

  // 10. Default / Unhandled
  return createRylowError({
    code: ErrorCode.INTERNAL_UNHANDLED,
    class: "internal",
    retryable: false,
    userMessage: rawMessage || "Unexpected model execution error",
    detail: rawMessage,
    audience: "user",
    cause: { status, message: rawMessage, provider: context?.provider },
  });
}

export interface RequestRepairResult {
  repaired: boolean;
  request: NormalizedRequest;
  strippedParam?: string | undefined;
  note?: string | undefined;
}

/**
 * Attempts one automatic repair for HTTP 400 parameter errors (e.g. xAI reasoning models
 * rejecting stop, presencePenalty, frequencyPenalty; or DeepSeek reasoning_content replay).
 * Normative reference: docs/blueprint/providers/PROVIDER_ADAPTERS.md §8
 */
export function repairRequestOn400(req: NormalizedRequest, err: unknown): RequestRepairResult {
  const rawMessage = extractErrorMessage(err);
  const lowerMsg = rawMessage.toLowerCase();

  // 1. Repair 'stop' parameter
  if (lowerMsg.includes("stop")) {
    const updated: NormalizedRequest = {
      ...req,
      stop: undefined,
    };
    return {
      repaired: true,
      request: updated,
      strippedParam: "stop",
      note: "Stripped unsupported 'stop' parameter from request",
    };
  }

  // 2. Repair 'presencePenalty'
  if (
    lowerMsg.includes("presence_penalty") ||
    lowerMsg.includes("presencepenalty") ||
    lowerMsg.includes("presence penalty")
  ) {
    const updated: NormalizedRequest = {
      ...req,
      presencePenalty: undefined,
    };
    return {
      repaired: true,
      request: updated,
      strippedParam: "presencePenalty",
      note: "Stripped unsupported 'presencePenalty' parameter from request",
    };
  }

  // 3. Repair 'frequencyPenalty'
  if (
    lowerMsg.includes("frequency_penalty") ||
    lowerMsg.includes("frequencypenalty") ||
    lowerMsg.includes("frequency penalty")
  ) {
    const updated: NormalizedRequest = {
      ...req,
      frequencyPenalty: undefined,
    };
    return {
      repaired: true,
      request: updated,
      strippedParam: "frequencyPenalty",
      note: "Stripped unsupported 'frequencyPenalty' parameter from request",
    };
  }

  // 4. Repair 'temperature'
  if (lowerMsg.includes("temperature")) {
    const updated: NormalizedRequest = {
      ...req,
      temperature: undefined,
    };
    return {
      repaired: true,
      request: updated,
      strippedParam: "temperature",
      note: "Stripped unsupported 'temperature' parameter from request",
    };
  }

  // 5. Repair 'topP'
  if (lowerMsg.includes("top_p") || lowerMsg.includes("topp") || lowerMsg.includes("top p")) {
    const updated: NormalizedRequest = {
      ...req,
      topP: undefined,
    };
    return {
      repaired: true,
      request: updated,
      strippedParam: "topP",
      note: "Stripped unsupported 'topP' parameter from request",
    };
  }

  // 6. Repair DeepSeek reasoning_content replay
  if (lowerMsg.includes("reasoning_content")) {
    let replayed = false;
    const newMessages: Message[] = req.messages.map((m) => {
      if (m.role === "assistant") {
        const hasTools = m.content.some((c) => c.type === "tool_call");
        const hasReasoning = m.content.some((c) => c.type === "reasoning");
        if (hasTools && !hasReasoning) {
          replayed = true;
          const contentWithReasoning: ContentBlock[] = [
            { type: "reasoning", text: "Continuing tool execution..." },
            ...m.content,
          ];
          return { ...m, content: contentWithReasoning };
        }
      }
      return m;
    });

    if (replayed) {
      return {
        repaired: true,
        request: { ...req, messages: newMessages },
        strippedParam: "reasoning_content",
        note: "Synthesized required reasoning_content block before tool calls",
      };
    }
  }

  // 7. General regex match for unknown parameter
  const match = lowerMsg.match(/(?:unknown|unsupported)\s+parameter:?\s*['"]?([a-zA-Z0-9_]+)['"]?/);
  if (match?.[1]) {
    const paramName = match[1];
    const anyReq = req as unknown as Record<string, unknown>;
    if (paramName in anyReq && anyReq[paramName] !== undefined) {
      const cloned = { ...anyReq };
      delete cloned[paramName];
      return {
        repaired: true,
        request: cloned as unknown as NormalizedRequest,
        strippedParam: paramName,
        note: `Stripped unsupported parameter '${paramName}'`,
      };
    }
  }

  return { repaired: false, request: req };
}

export interface FallbackRoutingConfig {
  fallback?: string[] | undefined;
  allowedProviders?: string[] | undefined;
  maxRetries?: number | undefined;
  retryBaseMs?: number | undefined;
  retryCapMs?: number | undefined;
  allowCrossProviderFallback?: boolean | undefined;
}

export interface StreamWithFallbackOptions {
  modelClient: ModelClient;
  getModelClient?: ((modelId: string) => ModelClient) | undefined;
  request: NormalizedRequest;
  signal?: AbortSignal | undefined;
  routing?: FallbackRoutingConfig | undefined;
  onRetry?: ((attempt: number, delayMs: number, error: RylowError) => void) | undefined;
  onFallback?:
    | ((
        fromProvider: string,
        toProvider: string,
        fromModel: string,
        toModel: string,
        reason: string,
      ) => Promise<void> | void)
    | undefined;
  onQuirk?: ((param: string, note: string) => Promise<void> | void) | undefined;
}

/**
 * Executes a streaming LLM call with:
 * 1. Automatic exponential backoff + jitter on retryable errors (429, 500, network)
 * 2. Automatic single-attempt 400 parameter auto-repair (stop, penalties, DeepSeek reasoning)
 * 3. Provider fallback chain on retry exhaustion or overload, respecting routing.allowedProviders
 *
 * Normative references:
 * - docs/blueprint/providers/PROVIDER_ADAPTERS.md §8
 * - docs/blueprint/agent/ROUTING_AND_BUDGETS.md §4
 */
export async function* streamWithRetryAndFallback(
  options: StreamWithFallbackOptions,
): AsyncGenerator<StreamEvent, void, unknown> {
  const { modelClient, getModelClient, signal, routing, onRetry, onFallback, onQuirk } = options;

  let currentModel = options.request.model.id;
  let activeReq = options.request;

  const fallbackList = routing?.fallback ?? [];
  const candidates = [currentModel, ...fallbackList];
  const allowedProviders = routing?.allowedProviders ? new Set(routing.allowedProviders) : null;

  let lastError: RylowError | undefined;

  for (let candidateIdx = 0; candidateIdx < candidates.length; candidateIdx++) {
    const candidate = candidates[candidateIdx];
    if (!candidate) continue;

    // If switching to a fallback model
    if (candidate !== currentModel) {
      const candidateProvider = candidate.includes("/")
        ? (candidate.split("/")[0] ?? "unknown")
        : candidate;

      // Gate: Check allowedProviders
      if (allowedProviders && !allowedProviders.has(candidateProvider)) {
        // Provider not allowed by policy — skip candidate
        continue;
      }

      // Convert history for the target model
      const converted = convertHistory(activeReq.messages, {
        sourceModel: currentModel,
        targetModel: candidate,
        targetProvider: candidateProvider,
      });

      const fromProvider = activeReq.model.provider;
      const fromModel = currentModel;

      currentModel = candidate;
      activeReq = {
        ...activeReq,
        model: {
          ...activeReq.model,
          id: candidate,
          name: candidate,
          provider: candidateProvider,
        },
        messages: converted.messages,
      };

      if (onFallback) {
        await onFallback(
          fromProvider,
          candidateProvider,
          fromModel,
          candidate,
          lastError?.userMessage ?? "Retryable error fallback",
        );
      }
    }

    const client = getModelClient ? getModelClient(currentModel) : modelClient;
    const maxRetries = routing?.maxRetries ?? 5;
    let attempt = 0;
    let repairedQuirkOnce = false;

    // Retry loop for this specific model candidate
    while (true) {
      if (signal?.aborted) {
        throw createRylowError({
          code: ErrorCode.CANCELLED,
          class: "internal",
          userMessage: "Operation cancelled by user",
          retryable: false,
        });
      }

      let hasYielded = false;
      try {
        const stream = client.stream(activeReq, signal);

        for await (const evt of stream) {
          hasYielded = true;
          yield evt;
        }

        // Successfully completed stream without errors
        return;
      } catch (err: unknown) {
        const classified = classifyProviderError(err, {
          provider: activeReq.model.provider,
          model: currentModel,
        });

        // Mid-stream retry duplicates output: once anything has been yielded, throw instead of retrying
        if (hasYielded) {
          throw classified;
        }

        lastError = classified;

        // 1. One-time 400 parameter auto-repair
        if (
          (classified.code === ErrorCode.PROVIDER_REQUEST_PARAM ||
            classified.code === ErrorCode.PROVIDER_REQUEST) &&
          !repairedQuirkOnce
        ) {
          const repair = repairRequestOn400(activeReq, err);
          if (repair.repaired) {
            repairedQuirkOnce = true;
            if (onQuirk) {
              await onQuirk(repair.strippedParam ?? "param", repair.note ?? "");
            }
            activeReq = repair.request;
            // Retry immediately with repaired request
            continue;
          }
        }

        // 2. Retryable error handling (429, 500, etc.)
        if (classified.retryable) {
          if (attempt < maxRetries) {
            let retryAfterHeader: string | number | undefined;
            if (typeof err === "object" && err !== null && "retryAfter" in err) {
              const val = (err as { retryAfter: unknown }).retryAfter;
              if (typeof val === "number" || typeof val === "string") {
                retryAfterHeader = val;
              }
            } else if (classified.retryAfter !== undefined) {
              retryAfterHeader = classified.retryAfter;
            } else if (classified.cause?.status === 429 && classified.cause.message) {
              const msMatch = classified.cause.message.match(/retryAfterMs:\s*(\d+)/i);
              if (msMatch?.[1]) {
                retryAfterHeader = String(Math.round(parseInt(msMatch[1], 10) / 1000));
              }
            }

            const delayMs = calculateBackoffMs(attempt, retryAfterHeader, {
              baseMs: routing?.retryBaseMs,
              capMs: routing?.retryCapMs,
            });

            if (onRetry) {
              onRetry(attempt + 1, delayMs, classified);
            }

            await new Promise<void>((resolve, reject) => {
              const timer = setTimeout(resolve, delayMs);
              if (signal) {
                signal.addEventListener(
                  "abort",
                  () => {
                    clearTimeout(timer);
                    reject(
                      createRylowError({
                        code: ErrorCode.CANCELLED,
                        class: "internal",
                        userMessage: "Cancelled during retry delay",
                        retryable: false,
                      }),
                    );
                  },
                  { once: true },
                );
              }
            });

            attempt++;
            continue;
          }

          // Retries exhausted for this candidate!
          // Break inner retry loop to try the next fallback candidate
          break;
        }

        // Non-retryable error (e.g. PROVIDER_AUTH, non-repairable 400, etc.)
        // Never fall back on auth errors per ROUTING_AND_BUDGETS.md §4
        throw classified;
      }
    }
  }

  // If all fallback candidates were exhausted, throw the last error
  throw (
    lastError ??
    createRylowError({
      code: ErrorCode.PROVIDER_RETRYABLE,
      class: "provider",
      retryable: false,
      userMessage: "All model providers and fallbacks were exhausted.",
    })
  );
}
