import { createRylowError, ErrorCode, type RylowError } from "@rylow/protocol";

/** Max wait for response headers after a model request is sent. */
export const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
/** Max silence between streamed body chunks before the request is aborted. */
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
  return err;
}

export interface RequestGuardOptions {
  provider: string;
  signal?: AbortSignal | undefined;
  connectTimeoutMs?: number | undefined;
  idleTimeoutMs?: number | undefined;
}

/**
 * Per-request timeouts for a streaming model call:
 * - connect: the request is aborted when no response headers arrive in time;
 * - idle: a watchdog, reset on every body chunk, aborts a silent stream.
 * Both raise retryable errors. A caller abort still wins and passes through.
 */
export class RequestGuard {
  private readonly controller = new AbortController();
  private readonly userSignal: AbortSignal | undefined;
  private readonly connectMs: number;
  private readonly idleMs: number;
  private readonly provider: string;
  readonly signal: AbortSignal;

  constructor(opts: RequestGuardOptions) {
    this.provider = opts.provider;
    this.connectMs = opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.idleMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.userSignal = opts.signal;
    this.signal = this.userSignal
      ? AbortSignal.any([this.userSignal, this.controller.signal])
      : this.controller.signal;
  }

  /** fetch with the guard's signal and a connect timer cleared once headers arrive. */
  async fetch(fetchFn: typeof fetch, url: string, init: RequestInit): Promise<Response> {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      this.controller.abort(this.connectTimeoutError());
    }, this.connectMs);
    try {
      return await fetchFn(url, { ...init, signal: this.signal });
    } catch (err) {
      if (timedOut && !this.userSignal?.aborted) throw this.connectTimeoutError();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Wraps a response body with the idle watchdog. */
  async *watch<T>(body: AsyncIterable<T>): AsyncGenerator<T, void, unknown> {
    const it = body[Symbol.asyncIterator]();
    let finished = false;
    try {
      while (true) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const idle = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(this.idleError()), this.idleMs);
        });
        const next = it.next();
        // If the watchdog wins, the abandoned read may reject later on abort.
        next.catch(() => {});
        let r: IteratorResult<T>;
        try {
          r = await Promise.race([next, idle]);
        } catch (err) {
          if ((err as RylowError | null)?.code === ErrorCode.PROVIDER_STREAM_IDLE) {
            this.controller.abort(err);
          }
          throw err;
        } finally {
          clearTimeout(timer);
        }
        if (r.done) {
          finished = true;
          return;
        }
        yield r.value;
      }
    } finally {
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
      userMessage: `${this.provider} did not respond within ${Math.round(this.connectMs / 1000)}s.`,
      audience: "user",
      cause: { provider: this.provider, message: "connect timeout waiting for response headers" },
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
}
