import {
  type ContentBlock,
  createRylowError,
  ErrorCode,
  type Message,
  type PerfTrace,
  type RylowError,
} from "@rylow/protocol";
import {
  BREAKER_DEFAULT_COOLDOWN_MS,
  BREAKER_QUOTA_COOLDOWN_MS,
  type CircuitBreaker,
  sharedBreaker,
} from "./breaker.js";
import { convertHistory } from "./convert.js";
import { getRequestPerf } from "./perf-context.js";
import { providerEnvVar } from "./registry.js";
import { calculateBackoffMs, parseRetryAfter, sleep } from "./retry.js";
import type { Effort, ModelClient, ModelInfo, NormalizedRequest, StreamEvent } from "./types.js";

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "message" in err && (err as { message: unknown }).message) {
    return String((err as { message: unknown }).message);
  }
  return String(err ?? "");
}

/** Error codes (Node/undici) that are worth retrying. */
const RETRYABLE_NET_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "ENETUNREACH",
  "ENETDOWN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "ERR_STREAM_PREMATURE_CLOSE",
]);

/** Provider error codes that mean "no money or quota", never worth retrying. */
const QUOTA_CODES = new Set([
  "insufficient_quota",
  "billing_hard_limit_reached",
  "credit_balance_too_low",
  "billing_error",
  "insufficient_balance",
  "payment_required",
]);

const QUOTA_TEXT = [
  "insufficient credits",
  "negative balance",
  "quota exceeded",
  "exceeded your current quota",
  "daily cap",
  "credit balance",
  "api usage limits",
  "spend limit",
  "insufficient balance",
  "out of credits",
];

const CONTEXT_TEXT = [
  "context length",
  "maximum context",
  "context window",
  "tokens exceed",
  "prompt is too long",
  "too many tokens",
  "context_length_exceeded",
  "string_above_max_length",
  "input token count",
  "exceeds the maximum number of tokens",
  "reduce the length of the messages",
];

/** First network-level error code found on the error or its `cause` chain (5 deep). */
export function networkErrorCode(err: unknown): string | undefined {
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur && typeof cur === "object"; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === "string" && /^(E[A-Z_]+|UND_ERR_[A-Z_]+|ERR_[A-Z_]+)$/.test(code)) {
      return code;
    }
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

/** String error code/type a provider sent (`insufficient_quota`, `overloaded_error`, ...). */
function providerErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  for (const key of ["code", "type", "providerCode"]) {
    const v = (err as Record<string, unknown>)[key];
    if (typeof v === "string" && /^[a-z][a-z0-9_]*$/.test(v)) return v;
  }
  return undefined;
}

/** Provider wording for "this model cannot call tools" (Ollama, OpenRouter, LM Studio, OpenAI-style). */
const NO_TOOLS_PATTERN =
  /(does not support|doesn'?t support|no endpoints found that support|not supported (for|with|by)).{0,40}\b(tools?|function)\b|\b(tool|function)[ _-](use|calling|calls?)\b.{0,30}(not (supported|available|enabled)|unsupported)|\btools? (is|are) not supported/i;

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
  }

  const networkCode = networkErrorCode(err);

  // 1. Authentication (401, 403; some providers, xAI and Google, answer a bad key with 400)
  const badKey400 =
    status === 400 &&
    /incorrect api key|invalid api key|api key not valid|invalid x-api-key/i.test(rawMessage);
  if (status === 401 || status === 403 || badKey400) {
    // Named for every surface: /login exists only in the interactive app, not in rylow -p.
    const fix = context?.provider
      ? ` Set ${providerEnvVar(context.provider)}, or run: rylow auth login ${context.provider}`
      : "";
    return createRylowError({
      code: ErrorCode.PROVIDER_AUTH,
      class: "auth",
      retryable: false,
      userMessage: `Authentication failed for provider${context?.provider ? ` '${context.provider}'` : ""}: the API key was rejected.${fix}`,
      detail: rawMessage,
      audience: "user",
      cause: { status, message: rawMessage, provider: context?.provider },
    });
  }

  // 2. Quota / Credits (402, negative balance, insufficient credits, free-tier daily cap)
  const providerCode = providerErrorCode(err);
  if (
    status === 402 ||
    (providerCode !== undefined && QUOTA_CODES.has(providerCode)) ||
    QUOTA_TEXT.some((t) => lowerMsg.includes(t))
  ) {
    return createRylowError({
      code: ErrorCode.PROVIDER_QUOTA,
      class: "budget",
      retryable: false,
      userMessage: `Provider${context?.provider ? ` '${context.provider}'` : ""} credit balance or daily quota exhausted.`,
      detail: rawMessage,
      audience: "user",
      cause: { status, message: rawMessage, provider: context?.provider },
    });
  }

  // 2b. The model cannot call tools (a request with tools was refused for that reason)
  if ((status === 400 || status === 404 || status === 422) && NO_TOOLS_PATTERN.test(rawMessage)) {
    return createRylowError({
      code: ErrorCode.PROVIDER_REQUEST,
      class: "provider",
      retryable: false,
      userMessage: `Model${context?.model ? ` '${context.model}'` : ""} does not support tool calling.`,
      detail: rawMessage,
      audience: "user",
      cause: { code: "NO_TOOLS", status, message: rawMessage, provider: context?.provider },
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
    });
  }

  // 3b. Context overflow (400 wording, or 413 request too large). Checked before the
  // generic retry branch so an overflow reported inside a stream still triggers compaction.
  if (
    status === 413 ||
    providerCode === "request_too_large" ||
    providerCode === "context_length_exceeded" ||
    ((status === 400 || status === 422) && CONTEXT_TEXT.some((t) => lowerMsg.includes(t)))
  ) {
    return createRylowError({
      code: ErrorCode.CONTEXT_OVERFLOW,
      class: "context",
      retryable: false,
      userMessage: `Context window exceeded on model${context?.model ? ` '${context.model}'` : ""}. Requires compaction.`,
      detail: rawMessage,
      audience: "user",
      cause: { status, message: rawMessage, provider: context?.provider },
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
    lowerMsg.includes("rate limit") ||
    lowerMsg.includes("too many requests") ||
    lowerMsg.includes("econnreset") ||
    lowerMsg.includes("etimedout") ||
    lowerMsg.includes("stream_idle") ||
    lowerMsg.includes("network reset") ||
    (status === undefined && networkCode !== undefined && RETRYABLE_NET_CODES.has(networkCode))
  ) {
    const isRateLimit = status === 429 || lowerMsg.includes("rate limit");
    const hintedWait = (err as { retryAfter?: unknown } | null)?.retryAfter;
    return createRylowError({
      code: ErrorCode.PROVIDER_RETRYABLE,
      class: "provider",
      retryable: true,
      // Read after the retries ran out (the live retry row has its own wording): it states what
      // happened, not "Backing off..." or "Retrying...".
      userMessage: isRateLimit
        ? `Rate limit reached on provider${context?.provider ? ` '${context.provider}'` : ""}${status ? ` (HTTP ${status})` : ""}. Wait a minute, or switch model.`
        : `Provider${context?.provider ? ` '${context.provider}'` : ""} is unavailable or overloaded (${status ? `HTTP ${status}` : "network error"}). Try again shortly, or switch model.`,
      detail: rawMessage,
      audience: "user",
      cause: {
        status,
        message: rawMessage,
        provider: context?.provider,
        ...(typeof hintedWait === "number" && Number.isFinite(hintedWait)
          ? { retryAfterSec: hintedWait }
          : {}),
      },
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
    });
  }

  // 7. General 4xx rejection (400, 422, other non-retryable client errors)
  if (status !== undefined && status >= 400 && status < 500) {
    return createRylowError({
      code: ErrorCode.PROVIDER_REQUEST,
      class: "provider",
      retryable: false,
      userMessage: `Provider rejected request (HTTP ${status}): ${rawMessage}`,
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

/**
 * Error for a provider stream whose body ended without the codec's terminal
 * marker (dropped connection, proxy cut-off). Retryable: nothing was lost
 * server-side, but the turn is incomplete and must not be treated as an answer.
 */
export function streamTruncatedError(provider: string): RylowError {
  return createRylowError({
    code: ErrorCode.PROVIDER_STREAM_TRUNCATED,
    class: "provider",
    retryable: true,
    userMessage: `The response stream from ${provider} ended before it was complete. Try again.`,
    audience: "user",
    cause: { provider, message: "stream ended without a terminal event" },
  });
}

/**
 * HTTP status equivalent of an error `type` sent inside a provider stream
 * (Anthropic `event: error`, OpenAI/OpenRouter `{"error":{...}}` chunks), so a
 * mid-stream error is classified exactly like the same error before headers.
 */
export function streamErrorStatus(type: string | undefined): number {
  switch (type) {
    case "overloaded_error":
      return 529;
    case "rate_limit_error":
    case "rate_limit_exceeded":
      return 429;
    case "invalid_request_error":
    case "invalid_prompt":
      return 400;
    case "authentication_error":
      return 401;
    case "permission_error":
      return 403;
    case "not_found_error":
      return 404;
    case "request_too_large":
      return 413;
    case "context_length_exceeded":
    case "string_above_max_length":
      return 400;
    case "insufficient_quota":
    case "billing_error":
    case "billing_hard_limit_reached":
    case "credit_balance_too_low":
      return 402;
    case "invalid_api_key":
      return 401;
    case "model_not_found":
      return 404;
    default:
      return 500;
  }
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

  // 0. Newer OpenAI models reject max_tokens in favor of max_completion_tokens.
  if (
    lowerMsg.includes("max_tokens") &&
    (lowerMsg.includes("max_completion_tokens") || lowerMsg.includes("unsupported")) &&
    req.providerOptions?.maxTokensField !== "max_completion_tokens"
  ) {
    return {
      repaired: true,
      request: {
        ...req,
        providerOptions: { ...req.providerOptions, maxTokensField: "max_completion_tokens" },
      },
      strippedParam: "max_tokens",
      note: "Sent max_completion_tokens instead of unsupported 'max_tokens'",
    };
  }

  // 1. Repair 'stop' parameter (only when the request actually sent one)
  if (req.stop !== undefined && lowerMsg.includes("stop")) {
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
  /** Max retries specifically for connection/stream timeout stalls (default 1). */
  maxTimeoutRetries?: number | undefined;
  /** Max times one request may be restarted after failing mid-stream (default 2). */
  maxMidStreamRetries?: number | undefined;
  retryBaseMs?: number | undefined;
  retryCapMs?: number | undefined;
  allowCrossProviderFallback?: boolean | undefined;
  /** Allow a fallback that costs more than 3x the failed model (default false). */
  allowCostIncrease?: boolean | undefined;
}

export interface StreamWithFallbackOptions {
  modelClient: ModelClient;
  getModelClient?: ((modelId: string) => ModelClient) | undefined;
  /**
   * Resolves a fallback ref ("provider/model") to full model info (caps, family,
   * window, pricing). Without it a candidate inherits the failed model's info and
   * only id/provider change. A ref it cannot resolve is skipped.
   */
  resolveModel?: ((ref: string) => ModelInfo | undefined) | undefined;
  request: NormalizedRequest;
  signal?: AbortSignal | undefined;
  routing?: FallbackRoutingConfig | undefined;
  perf?: PerfTrace | undefined;
  /** Cooldown tracker; defaults to the process-wide breaker. */
  breaker?: CircuitBreaker | undefined;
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

/** Output price (USD per 1M) of a model, when the catalog knows it. */
function outputPrice(m: ModelInfo): number | undefined {
  return m.pricing?.outputPerM ?? m.cost?.outputPerMillionUsd ?? undefined;
}

function requestHasImages(req: NormalizedRequest): boolean {
  return req.messages.some(
    (m) => Array.isArray(m.content) && m.content.some((b) => b.type === "image"),
  );
}

/** Keeps the effort only when the target model can map it. */
function effortFor(model: ModelInfo, effort: Effort | undefined): Effort | undefined {
  if (!effort) return undefined;
  const r = model.caps.reasoning;
  if (!r) return undefined;
  if (typeof r === "object" && (r.levels?.[effort] ?? null) === null) return undefined;
  return effort;
}

/**
 * Whether `cand` can take over from the active model: it must offer what the
 * request uses (tools, images), stay in the same cost class, and, after a context
 * overflow, have a larger window.
 */
function candidateFits(
  cand: ModelInfo,
  req: NormalizedRequest,
  mode: "any" | "larger-window",
  allowCostIncrease: boolean,
): boolean {
  if (req.tools.length > 0 && req.toolChoice !== "none" && cand.caps.tools === false) return false;
  if (requestHasImages(req) && cand.caps.vision === false) return false;
  if (req.responseFormat && cand.caps.jsonSchema === false) return false;
  if (mode === "larger-window") {
    const cur = req.model.contextWindow;
    if (cand.contextWindow == null || (cur != null && cand.contextWindow <= cur)) return false;
  }
  if (!allowCostIncrease) {
    const from = outputPrice(req.model);
    const to = outputPrice(cand);
    if (from !== undefined && to !== undefined && to > Math.max(from * 3, 0)) return false;
  }
  return true;
}

/** How a classified failure interacts with the fallback chain. */
function fallbackMode(c: RylowError): "after-retries" | "immediate" | "larger-window" | "never" {
  if (c.retryable) return "after-retries";
  if (c.code === ErrorCode.CONTEXT_OVERFLOW) return "larger-window";
  if (
    c.code === ErrorCode.PROVIDER_QUOTA ||
    c.code === ErrorCode.PROVIDER_MODEL_NOT_FOUND ||
    c.code === ErrorCode.PROVIDER_REFUSAL
  ) {
    return "immediate";
  }
  return "never";
}

function hintedRetryAfter(err: unknown, classified: RylowError): string | number | undefined {
  const hinted = (err as { retryAfter?: unknown } | null)?.retryAfter;
  if (typeof hinted === "number" && Number.isFinite(hinted)) return hinted;
  if (typeof hinted === "string") return hinted;
  if (classified.cause?.status === 429 && classified.cause.message) {
    const msMatch = classified.cause.message.match(/retryAfterMs:\s*(\d+)/i);
    if (msMatch?.[1]) return String(Math.round(parseInt(msMatch[1], 10) / 1000));
  }
  return undefined;
}

function cancelledError(message: string): RylowError {
  return createRylowError({
    code: ErrorCode.CANCELLED,
    class: "internal",
    userMessage: message,
    retryable: false,
  });
}

/**
 * Executes a streaming LLM call with:
 * 1. Exponential backoff + jitter on retryable errors (429, 5xx, network), honoring provider hints
 * 2. One automatic 400 parameter repair
 * 3. Restart after a mid-stream failure: a `reset` event tells the consumer to drop
 *    everything since the last `start`, then the request runs again
 * 4. A fallback chain (routing.fallback): after retries on a retryable error, at once on
 *    quota / model-not-found / refusal, and to a larger-window model on context overflow.
 *    Candidates resolve through `resolveModel` (real caps, family, window), must fit the
 *    request and the cost class, and are skipped while their circuit breaker is open.
 *
 * Normative references:
 * - docs/blueprint/providers/PROVIDER_ADAPTERS.md §8
 * - docs/blueprint/agent/ROUTING_AND_BUDGETS.md §4
 */
export async function* streamWithRetryAndFallback(
  options: StreamWithFallbackOptions,
): AsyncGenerator<StreamEvent, void, unknown> {
  const {
    modelClient,
    getModelClient,
    resolveModel,
    signal,
    routing,
    onRetry,
    onFallback,
    onQuirk,
  } = options;
  const breaker = options.breaker ?? sharedBreaker;
  const perf = options.perf ?? getRequestPerf(options.request);

  let currentModel = options.request.model.id;
  let activeReq = options.request;

  const fallbackList = routing?.fallback ?? [];
  const candidates = [currentModel, ...fallbackList.filter((c) => c !== currentModel)];
  const allowedProviders = routing?.allowedProviders ? new Set(routing.allowedProviders) : null;
  const allowCostIncrease = routing?.allowCostIncrease === true;
  const maxRetries = routing?.maxRetries ?? 5;
  // A timeout already waited minutes; one more try is enough before telling the user.
  const maxTimeoutRetries = routing?.maxTimeoutRetries ?? 1;
  const maxMidStreamRetries = routing?.maxMidStreamRetries ?? 2;

  let lastError: RylowError | undefined;
  /** Mode the last failure asked for; a context overflow only moves to a larger window. */
  let nextMode: "any" | "larger-window" = "any";

  for (let candidateIdx = 0; candidateIdx < candidates.length; candidateIdx++) {
    const candidate = candidates[candidateIdx];
    if (!candidate) continue;

    // A candidate that is cooling down is skipped while another one is not.
    if (
      candidates.length > 1 &&
      breaker.isOpen(candidate) &&
      candidates.some((c) => c !== candidate && !breaker.isOpen(c))
    ) {
      continue;
    }

    // If switching to a fallback model
    if (candidate !== currentModel) {
      const resolved = resolveModel?.(candidate);
      if (resolveModel && !resolved) continue; // unknown ref

      const candidateProvider =
        resolved?.provider ||
        (candidate.includes("/")
          ? (candidate.split("/")[0] ?? "unknown")
          : activeReq.model.provider);

      // Gate: Check allowedProviders
      if (allowedProviders && !allowedProviders.has(candidateProvider)) {
        // Provider not allowed by policy — skip candidate
        continue;
      }

      const nextModel: ModelInfo = resolved
        ? { ...resolved, id: candidate }
        : { ...activeReq.model, id: candidate, name: candidate, provider: candidateProvider };

      if (resolved && !candidateFits(nextModel, activeReq, nextMode, allowCostIncrease)) continue;

      // Convert history for the target model
      const converted = convertHistory(activeReq.messages, {
        sourceModel: currentModel,
        sourceProvider: activeReq.model.provider,
        sourceFamily: activeReq.model.family,
        targetModel: candidate,
        targetProvider: candidateProvider,
        targetFamily: nextModel.family,
        ...(resolved ? { targetCaps: nextModel.caps } : {}),
      });

      const fromProvider = activeReq.model.provider;
      const fromModel = currentModel;

      const maxOut = nextModel.maxOutput;
      currentModel = candidate;
      activeReq = {
        ...activeReq,
        model: nextModel,
        messages: converted.messages,
        effort: resolved ? effortFor(nextModel, activeReq.effort) : activeReq.effort,
        maxOutputTokens:
          resolved && maxOut != null && maxOut > 0
            ? Math.min(activeReq.maxOutputTokens, maxOut)
            : activeReq.maxOutputTokens,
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
    let attempt = 0;
    let timeoutAttempts = 0;
    let midStreamRetries = 0;
    let repairedQuirkOnce = false;

    // Retry loop for this specific model candidate
    while (true) {
      if (signal?.aborted) throw cancelledError("Operation cancelled by user");

      // Set once output reached the caller. A bare `start` event carries no
      // output, so a failure right after it can still be retried cleanly.
      let hasYielded = false;
      const attemptStartMs = perf?.enabled ? performance.now() : 0;
      let sawFirstEvent = false;
      let sawFirstReasoning = false;
      let sawFirstText = false;
      try {
        const stream = client.stream(activeReq, signal);

        for await (const evt of stream) {
          if (perf?.enabled) {
            const elapsed = performance.now() - attemptStartMs;
            if (!sawFirstEvent) {
              sawFirstEvent = true;
              perf.setCounter("firstEventMs", elapsed);
            }
            if (!sawFirstReasoning && evt.type === "reasoning.delta" && evt.text) {
              sawFirstReasoning = true;
              perf.setCounter("firstReasoningMs", elapsed);
            }
            if (!sawFirstText && evt.type === "text.delta" && evt.text) {
              sawFirstText = true;
              perf.setCounter("firstTextDeltaMs", elapsed);
            }
            if (evt.type === "usage") {
              const cached = evt.usage.cacheReadTokens ?? 0;
              perf.setMeta("cacheUsed", cached > 0);
              perf.setCounter("cachedInputTokens", cached);
            }
          }
          if (evt.type !== "start") hasYielded = true;
          yield evt;
        }

        // Successfully completed stream without errors
        breaker.success(currentModel);
        return;
      } catch (err: unknown) {
        if (signal?.aborted) throw cancelledError("Operation cancelled by user");
        const classified = classifyProviderError(err, {
          provider: activeReq.model.provider,
          model: currentModel,
        });
        lastError = classified;
        const mode = fallbackMode(classified);

        // 1. One-time 400 parameter auto-repair (before any output only)
        if (
          !hasYielded &&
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

        // 2. Retryable error handling (429, 500, mid-stream drops, etc.)
        const isTimeoutStall =
          classified.code === ErrorCode.PROVIDER_STREAM_IDLE ||
          /timeout|idle/i.test(classified.cause?.message ?? "");
        if (mode === "after-retries") {
          const allowedHere =
            attempt < maxRetries &&
            (!isTimeoutStall || timeoutAttempts < maxTimeoutRetries) &&
            (!hasYielded || midStreamRetries < maxMidStreamRetries);
          if (allowedHere) {
            if (isTimeoutStall) timeoutAttempts++;
            const delayMs = calculateBackoffMs(attempt, hintedRetryAfter(err, classified), {
              baseMs: routing?.retryBaseMs,
              capMs: routing?.retryCapMs,
            });

            if (perf?.enabled) {
              perf.incCounter("retryCount", 1);
              perf.incCounter("retryWaitMs", delayMs);
            }
            if (onRetry) {
              onRetry(attempt + 1, delayMs, classified);
            }
            if (hasYielded) {
              // Tell the consumer to drop the partial answer: the request runs again.
              midStreamRetries++;
              yield { type: "reset", reason: classified.userMessage };
            }

            await sleep(delayMs, signal);

            attempt++;
            continue;
          }

          // Retries exhausted for this candidate. Cool it down and, unless output
          // already reached the caller, try the next fallback candidate.
          if (hasYielded) throw classified;
          const hint = hintedRetryAfter(err, classified);
          const hintMs = hint === undefined ? undefined : parseRetryAfter(hint);
          breaker.trip(currentModel, hintMs ?? BREAKER_DEFAULT_COOLDOWN_MS);
          nextMode = "any";
          break;
        }

        // Quota, missing model and refusals can move to another model; a context
        // overflow only to one with a larger window. Never after output was shown.
        if (!hasYielded && (mode === "immediate" || mode === "larger-window")) {
          const rest = candidates.slice(candidateIdx + 1);
          if (rest.length > 0) {
            if (classified.code === ErrorCode.PROVIDER_QUOTA) {
              breaker.trip(currentModel, BREAKER_QUOTA_COOLDOWN_MS);
            }
            nextMode = mode === "larger-window" ? "larger-window" : "any";
            break;
          }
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
