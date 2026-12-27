import { createRylowError } from "@rylow/protocol";

export interface RetryOptions {
  maxRetries?: number | undefined;
  baseMs?: number | undefined;
  capMs?: number | undefined;
  maxWaitMs?: number | undefined; // Max allowed retry-after wait (default 300s)
  signal?: AbortSignal | undefined;
  onRetry?: ((attempt: number, delayMs: number, err: unknown) => void) | undefined;
}

export interface BackoffOptions {
  baseMs?: number | undefined;
  capMs?: number | undefined;
  maxWaitMs?: number | undefined;
  /** Longest delay taken from a provider retry-after hint (default 60s). */
  retryAfterCapMs?: number | undefined;
}

/** A provider hint above this is treated as a quota window and ends retrying. */
export const MAX_RETRYABLE_WAIT_MS = 300_000;

/**
 * Sleeps `ms`, rejecting with CANCELLED when `signal` aborts. Rejects at once for an
 * already-aborted signal and always removes its abort listener.
 */
export function sleep(ms: number, signal?: AbortSignal | undefined): Promise<void> {
  const cancelled = () =>
    createRylowError({
      code: "CANCELLED",
      class: "internal",
      userMessage: "Cancelled during retry delay",
      retryable: false,
    });
  if (signal?.aborted) return Promise.reject(cancelled());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(cancelled());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Longest single wait taken from a provider Retry-After / retryDelay hint. */
export const RETRY_AFTER_CAP_MS = 60_000;

/**
 * Parse retry-after header value (either seconds or HTTP-date).
 */
export function parseRetryAfter(header: string | number | null | undefined): number | undefined {
  if (header === null || header === undefined) return undefined;

  if (typeof header === "number") {
    return Math.max(0, header * 1000);
  }

  const str = String(header).trim();
  // Delta-seconds; fractions come from retry-after-ms / RetryInfo conversions.
  if (/^\d+(\.\d+)?$/.test(str)) {
    return Math.round(Number(str) * 1000);
  }

  // Check if it's an HTTP date
  const parsedDate = Date.parse(str);
  if (!Number.isNaN(parsedDate)) {
    const diff = parsedDate - Date.now();
    return Math.max(0, diff);
  }

  return undefined;
}

/**
 * Calculate backoff delay with full jitter exponential backoff.
 * Normative reference: docs/blueprint/providers/PROVIDER_ADAPTERS.md §8
 */
export function calculateBackoffMs(
  attempt: number,
  retryAfterHeader?: string | number | null | undefined,
  options: BackoffOptions = {},
): number {
  const base = options.baseMs ?? 500;
  const cap = options.capMs ?? 30000;
  const maxWait = options.maxWaitMs ?? MAX_RETRYABLE_WAIT_MS;

  const retryAfter = parseRetryAfter(retryAfterHeader);
  if (retryAfter !== undefined) {
    if (retryAfter > maxWait) {
      // A wait this long is a quota window, not a blip: stop and let fallback take over.
      throw createRylowError({
        code: "PROVIDER_QUOTA",
        class: "budget",
        userMessage: `Provider rate limit wait (${Math.round(retryAfter / 1000)}s) exceeds max allowed wait (${Math.round(maxWait / 1000)}s)`,
        retryable: false,
      });
    }
    // Honor the provider's hint, but never sleep longer than the cap.
    return Math.min(retryAfter, options.retryAfterCapMs ?? RETRY_AFTER_CAP_MS);
  }

  // Full jitter: random between 0.5 and 1.0 * min(cap, base * 2^attempt)
  const exponential = Math.min(cap, base * 2 ** attempt);
  const jitterFactor = 0.5 + Math.random() * 0.5;
  return Math.floor(exponential * jitterFactor);
}

/**
 * Determine if an error is retryable.
 */
export function isRetryableError(err: unknown): boolean {
  if (typeof err === "object" && err !== null) {
    if ("retryable" in err && (err as { retryable: boolean }).retryable === true) {
      return true;
    }
    if ("code" in err && (err as { code: string }).code === "PROVIDER_RETRYABLE") {
      return true;
    }
    if ("status" in err) {
      const status = (err as { status: number }).status;
      return status === 429 || (status >= 500 && status <= 504);
    }
  }
  return false;
}

/**
 * Execute an async operation with automatic retries and exponential backoff.
 */
export async function executeWithRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 5;
  let attempt = 0;

  while (true) {
    if (options.signal?.aborted) {
      throw createRylowError({
        code: "CANCELLED",
        class: "internal",
        userMessage: "Operation cancelled by user",
        retryable: false,
      });
    }

    try {
      return await operation(attempt);
    } catch (err) {
      if (attempt >= maxRetries || !isRetryableError(err)) {
        throw err;
      }

      let retryAfterHeader: string | number | undefined;
      if (typeof err === "object" && err !== null && "retryAfter" in err) {
        const hinted = (err as { retryAfter: unknown }).retryAfter;
        if (typeof hinted === "number" || typeof hinted === "string") retryAfterHeader = hinted;
      }

      const delayMs = calculateBackoffMs(attempt, retryAfterHeader, options);

      if (options.onRetry) {
        options.onRetry(attempt + 1, delayMs, err);
      }

      await sleep(delayMs, options.signal);

      attempt++;
    }
  }
}
