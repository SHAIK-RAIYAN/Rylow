import { describe, expect, it } from "vitest";
import {
  calculateBackoffMs,
  executeWithRetry,
  isRetryableError,
  parseRetryAfter,
} from "../src/retry.js";

describe("Retry & Backoff (M1-T03)", () => {
  it("calculates exponential backoff with full jitter within bounds", () => {
    const base = 500;
    const cap = 30000;

    for (let attempt = 0; attempt < 5; attempt++) {
      const delay = calculateBackoffMs(attempt, undefined, { baseMs: base, capMs: cap });
      const maxExpected = Math.min(cap, base * 2 ** attempt);
      const minExpected = maxExpected * 0.5;

      expect(delay).toBeGreaterThanOrEqual(minExpected - 1);
      expect(delay).toBeLessThanOrEqual(maxExpected);
    }

    // High attempt capped at capMs
    const highAttempt = calculateBackoffMs(10, undefined, { baseMs: base, capMs: cap });
    expect(highAttempt).toBeLessThanOrEqual(cap);
    expect(highAttempt).toBeGreaterThanOrEqual(cap * 0.5 - 1);
  });

  it("parses retry-after header correctly", () => {
    expect(parseRetryAfter(5)).toBe(5000);
    expect(parseRetryAfter("10")).toBe(10000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter(undefined)).toBeUndefined();
  });

  it("respects retry-after header and enforces 120s ceiling", () => {
    const delay = calculateBackoffMs(0, "15");
    expect(delay).toBe(15000);

    // Exceeding 120s ceiling throws non-retryable error
    expect(() => calculateBackoffMs(0, "150")).toThrowError(/exceeds max allowed wait/);
  });

  it("identifies retryable error codes and HTTP statuses", () => {
    expect(isRetryableError({ status: 429 })).toBe(true);
    expect(isRetryableError({ status: 500 })).toBe(true);
    expect(isRetryableError({ status: 502 })).toBe(true);
    expect(isRetryableError({ status: 503 })).toBe(true);
    expect(isRetryableError({ status: 504 })).toBe(true);
    expect(isRetryableError({ code: "PROVIDER_RETRYABLE" })).toBe(true);
    expect(isRetryableError({ retryable: true })).toBe(true);

    // Non-retryable
    expect(isRetryableError({ status: 400 })).toBe(false);
    expect(isRetryableError({ status: 401 })).toBe(false);
    expect(isRetryableError({ status: 403 })).toBe(false);
    expect(isRetryableError({ status: 404 })).toBe(false);
    expect(isRetryableError("unknown error")).toBe(false);
  });

  it("retries operations upon retryable failures and succeeds", async () => {
    let attempts = 0;

    const result = await executeWithRetry(
      async (attempt) => {
        attempts++;
        if (attempt < 2) {
          const err = new Error("Rate limit exceeded") as Error & { status: number };
          err.status = 429;
          throw err;
        }
        return "success";
      },
      {
        baseMs: 5,
        capMs: 20,
        maxRetries: 3,
      },
    );

    expect(result).toBe("success");
    expect(attempts).toBe(3);
  });

  it("fails fast when error is non-retryable", async () => {
    let attempts = 0;

    await expect(
      executeWithRetry(
        async () => {
          attempts++;
          const err = new Error("Invalid API key") as Error & { status: number };
          err.status = 401;
          throw err;
        },
        { baseMs: 5, maxRetries: 3 },
      ),
    ).rejects.toThrow("Invalid API key");

    expect(attempts).toBe(1);
  });

  it("aborts when signal is cancelled", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(executeWithRetry(async () => "ok", { signal: controller.signal })).rejects.toThrow(
      /cancelled/i,
    );
  });
});
