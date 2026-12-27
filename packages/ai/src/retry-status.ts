import type { RylowError } from "@rylow/protocol";

/**
 * What the working row says while a request waits to be retried: "Retrying in 4s (rate limited)".
 * The reason is a closed set so the UI never has to parse provider text.
 */
export type RetryReason = "rate_limited" | "overloaded" | "network" | "server";

export interface RetryStatus {
  /** 1-based number of the retry about to run. */
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  reason: RetryReason;
  provider?: string | undefined;
  /** Ready-to-show text. */
  label: string;
}

const REASON_TEXT: Record<RetryReason, string> = {
  rate_limited: "rate limited",
  overloaded: "overloaded",
  network: "network",
  server: "server error",
};

/** Why a retryable error is being retried, from its status and message. */
export function retryReasonOf(
  error: Pick<RylowError, "cause" | "detail" | "userMessage">,
): RetryReason {
  const status = error.cause?.status;
  const text = `${error.cause?.message ?? ""} ${error.detail ?? ""}`.toLowerCase();
  if (status === 429 || text.includes("rate limit") || text.includes("too many requests")) {
    return "rate_limited";
  }
  if (status === 503 || status === 529 || text.includes("overloaded")) return "overloaded";
  if (status !== undefined && status >= 500) return "server";
  return "network";
}

/** "Retrying in 4s (rate limited)". Waits under a second read as 1s. */
export function formatRetryLabel(delayMs: number, reason: RetryReason): string {
  const seconds = Math.max(1, Math.ceil(delayMs / 1000));
  return `Retrying in ${seconds}s (${REASON_TEXT[reason]})`;
}

export function buildRetryStatus(
  attempt: number,
  maxAttempts: number,
  delayMs: number,
  error: Pick<RylowError, "cause" | "detail" | "userMessage">,
): RetryStatus {
  const reason = retryReasonOf(error);
  return {
    attempt,
    maxAttempts,
    delayMs,
    reason,
    provider: error.cause?.provider,
    label: formatRetryLabel(delayMs, reason),
  };
}
