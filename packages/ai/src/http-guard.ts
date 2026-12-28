import { createRylowError, ErrorCode, type PerfTrace, type RylowError } from "@rylow/protocol";

/**
 * Max wait for response headers after a model request is sent. Hosted APIs often send the
 * headers only with the first token, so a thinking model (or a busy free tier) can be silent
 * for a long time before them; a host that cannot be reached at all fails much sooner, with
 * the TCP or DNS error. As long as the idle watchdog: no data for two minutes is a stall.
 */
export const DEFAULT_CONNECT_TIMEOUT_MS = 120_000;
/** Max wait for the first body chunk from hosted providers after headers arrive. */
export const DEFAULT_FIRST_CHUNK_TIMEOUT_MS = 120_000;
/** Max wait for the first body chunk from local inference engines (Ollama, llama.cpp, vLLM). */
export const DEFAULT_LOCAL_FIRST_CHUNK_TIMEOUT_MS = 600_000;
/** Local engines may spend minutes on prompt prefill before the first byte. */
export const DEFAULT_LOCAL_CONNECT_TIMEOUT_MS = 600_000;
/** Max silence between chunks from a local engine (a loaded CPU can pause long). */
export const DEFAULT_LOCAL_IDLE_TIMEOUT_MS = 300_000;
/** Max silence between streamed body chunks once streaming has started. */
export const DEFAULT_IDLE_TIMEOUT_MS = 120_000;

function header(headers: Headers | undefined, name: string): string | null {
  try {
    return headers?.get?.(name) ?? null;
  } catch {
    return null;
  }
}

/**
 * Seconds a provider asked us to wait before retrying, in priority order:
 * `retry-after-ms` header, `retry-after` header (seconds or HTTP date), then a
 * Gemini `error.details[].retryDelay` such as `"36s"`. Undefined when absent.
 */
export function retryAfterSeconds(
  headers: Headers | undefined,
  bodyText: string | undefined,
): number | undefined {
  const ms = header(headers, "retry-after-ms")?.trim();
  if (ms && /^\d+(\.\d+)?$/.test(ms)) return Number(ms) / 1000;

  const ra = header(headers, "retry-after")?.trim();
  if (ra) {
    if (/^\d+(\.\d+)?$/.test(ra)) return Number(ra);
    const date = Date.parse(ra);
    if (!Number.isNaN(date)) return Math.max(0, (date - Date.now()) / 1000);
  }

  if (bodyText) {
    try {
      const parsed = JSON.parse(bodyText) as { error?: { details?: unknown } } | null;
      const details = parsed?.error?.details;
      if (Array.isArray(details)) {
        for (const d of details) {
          const delay = (d as { retryDelay?: unknown } | null)?.retryDelay;
          if (typeof delay !== "string") continue;
          const m = /^(\d+(?:\.\d+)?)s$/.exec(delay.trim());
          if (m?.[1]) return Number(m[1]);
        }
      }
    } catch {
      // Not JSON: no body hint.
    }
  }
  return undefined;
}

/** Attaches the provider's retry hint (seconds) to a thrown HTTP error. */
export function withRetryAfter(
  err: RylowError,
  headers: Headers | undefined,
  bodyText: string | undefined,
): RylowError {
  const sec = retryAfterSeconds(headers, bodyText);
  if (sec !== undefined) err.retryAfter = sec;
  // Anthropic: `x-should-retry: false` means the same request will fail again.
  if (header(headers, "x-should-retry")?.trim().toLowerCase() === "false") {
    (err as { retryable: boolean }).retryable = false;
  }
  return err;
}

export interface RequestGuardOptions {
  provider: string;
  signal?: AbortSignal | undefined;
  connectTimeoutMs?: number | undefined;
  firstChunkTimeoutMs?: number | undefined;
  idleTimeoutMs?: number | undefined;
  totalTimeoutMs?: number | undefined;
  isLocal?: boolean | undefined;
  perf?: PerfTrace | undefined;
}

/**
 * Per-request timeouts for a streaming model call:
 * - connect: max wait for HTTP response headers;
 * - firstChunk: max wait for the first body chunk after headers arrive (shorter for hosted APIs,
 *   longer for local inference servers so model load / prompt eval still completes);
 * - idle: watchdog, reset on every body chunk, aborting a stalled mid-stream connection;
 * - total: optional overall deadline covering headers + full stream.
 * A caller abort still wins and passes through.
 */
export class RequestGuard {
  private readonly controller = new AbortController();
  private readonly userSignal: AbortSignal | undefined;
  private readonly connectMs: number;
  private readonly firstChunkMs: number;
  private readonly idleMs: number;
  private readonly totalMs: number | undefined;
  private readonly provider: string;
  private readonly perf: PerfTrace | undefined;
  private requestStartMs = 0;
  private totalTimer: ReturnType<typeof setTimeout> | undefined;
  private totalTimedOut = false;
  readonly signal: AbortSignal;

  constructor(opts: RequestGuardOptions) {
    this.provider = opts.provider;
    this.connectMs =
      opts.connectTimeoutMs ??
      (opts.isLocal ? DEFAULT_LOCAL_CONNECT_TIMEOUT_MS : DEFAULT_CONNECT_TIMEOUT_MS);
    this.idleMs =
      opts.idleTimeoutMs ??
      (opts.isLocal ? DEFAULT_LOCAL_IDLE_TIMEOUT_MS : DEFAULT_IDLE_TIMEOUT_MS);
    // Hosted: never wait longer for the first chunk than for any later one. Local: prefill
    // of a long prompt is not a stall, so the first chunk gets its own (long) allowance.
    this.firstChunkMs =
      opts.firstChunkTimeoutMs ??
      (opts.isLocal
        ? DEFAULT_LOCAL_FIRST_CHUNK_TIMEOUT_MS
        : Math.min(DEFAULT_FIRST_CHUNK_TIMEOUT_MS, this.idleMs));
    this.totalMs = opts.totalTimeoutMs;
    this.perf = opts.perf;
    this.userSignal = opts.signal;
    this.signal = this.userSignal
      ? AbortSignal.any([this.userSignal, this.controller.signal])
      : this.controller.signal;
  }

  private armTotalTimer(): void {
    if (this.totalMs === undefined || this.totalTimer !== undefined) return;
    this.totalTimer = setTimeout(() => {
      this.totalTimedOut = true;
      this.controller.abort(this.totalTimeoutError());
    }, this.totalMs);
    // The deadline alone must not keep the process alive.
    this.totalTimer.unref?.();
  }

  private clearTotalTimer(): void {
    if (this.totalTimer !== undefined) {
      clearTimeout(this.totalTimer);
      this.totalTimer = undefined;
    }
  }

  /** fetch with the guard's signal and a connect timer cleared once headers arrive. */
  async fetch(fetchFn: typeof fetch, url: string, init: RequestInit): Promise<Response> {
    this.requestStartMs = performance.now();
    this.armTotalTimer();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      this.controller.abort(this.connectTimeoutError());
    }, this.connectMs);
    try {
      const res = await fetchFn(url, { ...init, signal: this.signal });
      if (this.perf?.enabled) {
        const headerMs = performance.now() - this.requestStartMs;
        this.perf.setCounter("httpHeadersMs", headerMs);
        this.perf.recordDuration("http_headers", headerMs, { provider: this.provider });
      }
      return res;
    } catch (err) {
      if (this.totalTimedOut && !this.userSignal?.aborted) throw this.totalTimeoutError();
      if (timedOut && !this.userSignal?.aborted) {
        this.clearTotalTimer();
        throw this.connectTimeoutError();
      }
      this.clearTotalTimer();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Wraps a response body with independent first-chunk and inter-chunk watchdogs. */
  async *watch<T>(body: AsyncIterable<T>): AsyncGenerator<T, void, unknown> {
    const it = body[Symbol.asyncIterator]();
    let finished = false;
    let sawFirstChunk = false;
    let lastChunkAt = performance.now();
    let chunkCount = 0;
    let maxGapMs = 0;
    try {
      while (true) {
        const timeoutMs = sawFirstChunk ? this.idleMs : this.firstChunkMs;
        let timer: ReturnType<typeof setTimeout> | undefined;
        // Checked before the idle timer exists: a timer left armed here would later reject
        // a promise nobody listens to.
        if (this.totalTimedOut) {
          this.clearTotalTimer();
          throw this.totalTimeoutError();
        }
        const idle = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(sawFirstChunk ? this.idleError() : this.firstChunkTimeoutError()),
            timeoutMs,
          );
        });
        const next = it.next();
        // If the watchdog wins, the abandoned read may reject later on abort.
        next.catch(() => {});
        let r: IteratorResult<T>;
        try {
          r = await Promise.race([next, idle]);
        } catch (err) {
          if (this.totalTimedOut && !this.userSignal?.aborted) {
            throw this.totalTimeoutError();
          }
          if ((err as RylowError | null)?.code === ErrorCode.PROVIDER_STREAM_IDLE) {
            this.controller.abort(err);
          }
          throw err;
        } finally {
          clearTimeout(timer);
        }
        if (r.done) {
          finished = true;
          if (this.perf?.enabled) {
            this.perf.setCounter("chunkCount", chunkCount);
            this.perf.setCounter("maxStreamGapMs", maxGapMs);
          }
          return;
        }
        const now = performance.now();
        chunkCount += 1;
        if (!sawFirstChunk) {
          sawFirstChunk = true;
          if (this.perf?.enabled) {
            const firstMs = this.requestStartMs > 0 ? now - this.requestStartMs : now - lastChunkAt;
            this.perf.setCounter("firstBodyChunkMs", firstMs);
            this.perf.recordDuration("first_body_chunk", firstMs, { provider: this.provider });
          }
        } else {
          const gap = now - lastChunkAt;
          if (gap > maxGapMs) maxGapMs = gap;
        }
        lastChunkAt = now;
        yield r.value;
      }
    } finally {
      this.clearTotalTimer();
      if (!finished) {
        // Do not await: a stalled body may never settle its pending read.
        it.return?.()?.catch(() => {});
      }
    }
  }

  private connectTimeoutError(): RylowError {
    return createRylowError({
      code: ErrorCode.PROVIDER_RETRYABLE,
      class: "provider",
      retryable: true,
      userMessage: `${this.provider} did not start answering within ${Math.round(this.connectMs / 1000)}s.`,
      hint: "Raise network.connectTimeoutMs in settings for slow or reasoning models.",
      audience: "user",
      cause: { provider: this.provider, message: "connect timeout waiting for response headers" },
    });
  }

  private firstChunkTimeoutError(): RylowError {
    return createRylowError({
      code: ErrorCode.PROVIDER_STREAM_IDLE,
      class: "provider",
      retryable: true,
      userMessage: `No response data received from ${this.provider} within ${Math.round(this.firstChunkMs / 1000)}s (first-chunk timeout).`,
      hint: "Raise network.firstChunkTimeoutMs in settings for slow or reasoning models.",
      audience: "user",
      cause: {
        provider: this.provider,
        message: "first-chunk timeout: no body data received after headers",
      },
    });
  }

  private idleError(): RylowError {
    return createRylowError({
      code: ErrorCode.PROVIDER_STREAM_IDLE,
      class: "provider",
      retryable: true,
      userMessage: `The response stream from ${this.provider} stalled for ${Math.round(this.idleMs / 1000)}s and was aborted.`,
      hint: "Raise network.idleTimeoutMs in settings for slow local models.",
      audience: "user",
      cause: { provider: this.provider, message: "no stream data within the idle timeout" },
    });
  }

  private totalTimeoutError(): RylowError {
    return createRylowError({
      code: ErrorCode.PROVIDER_RETRYABLE,
      class: "provider",
      retryable: true,
      userMessage: `${this.provider} request exceeded ${Math.round((this.totalMs ?? 0) / 1000)}s total timeout.`,
      hint: "Raise network.requestTimeoutMs in settings if long responses are expected.",
      audience: "user",
      cause: { provider: this.provider, message: "request timeout exceeded total deadline" },
    });
  }
}
