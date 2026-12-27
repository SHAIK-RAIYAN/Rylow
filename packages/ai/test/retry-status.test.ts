import { createRylowError, ErrorCode } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { classifyProviderError } from "../src/error-taxonomy.js";
import { buildRetryStatus, formatRetryLabel, retryReasonOf } from "../src/retry-status.js";

const err = (status: number, message = "x", provider = "groq") =>
  classifyProviderError(Object.assign(new Error(message), { status }), { provider });

describe("retry status (UX2-P04)", () => {
  it("labels the wait in whole seconds with the reason", () => {
    expect(formatRetryLabel(4000, "rate_limited")).toBe("Retrying in 4s (rate limited)");
    expect(formatRetryLabel(100, "network")).toBe("Retrying in 1s (network)");
    expect(formatRetryLabel(3200, "overloaded")).toBe("Retrying in 4s (overloaded)");
  });

  it("derives the reason from the classified error", () => {
    expect(retryReasonOf(err(429))).toBe("rate_limited");
    expect(retryReasonOf(err(503))).toBe("overloaded");
    expect(retryReasonOf(err(500))).toBe("server");
    expect(retryReasonOf(classifyProviderError(new Error("read ECONNRESET")))).toBe("network");
  });

  it("builds a status the app can show", () => {
    const s = buildRetryStatus(2, 5, 4000, err(429, "slow down", "groq"));
    expect(s).toMatchObject({
      attempt: 2,
      maxAttempts: 5,
      delayMs: 4000,
      reason: "rate_limited",
      provider: "groq",
      label: "Retrying in 4s (rate limited)",
    });
  });
});

describe("provider error classification (UX2-P04)", () => {
  it("keeps Retry-After on the error cause", () => {
    const e = classifyProviderError(
      Object.assign(new Error("429"), { status: 429, retryAfter: 42 }),
    );
    expect(e.cause?.retryAfterSec).toBe(42);
    expect(e.cause?.status).toBe(429);
  });

  it("recognises a model without tool calling (Ollama, OpenRouter, LM Studio wording)", () => {
    for (const [status, msg] of [
      [400, "registry.ollama.ai/library/llama3:8b does not support tools"],
      [404, "No endpoints found that support tool use. Try disabling tools"],
      [400, "Tool use is not supported by this model"],
    ] as const) {
      const e = classifyProviderError(Object.assign(new Error(msg), { status }), {
        model: "x/y",
      });
      expect(e.cause?.code).toBe("NO_TOOLS");
      expect(e.code).not.toBe(ErrorCode.PROVIDER_MODEL_NOT_FOUND);
    }
  });

  it("still treats a plain 404 as model not found", () => {
    const e = classifyProviderError(Object.assign(new Error("model x not found"), { status: 404 }));
    expect(e.code).toBe(ErrorCode.PROVIDER_MODEL_NOT_FOUND);
  });

  it("passes structured RylowErrors through unchanged", () => {
    const own = createRylowError({
      code: ErrorCode.PROVIDER_AUTH,
      class: "auth",
      retryable: false,
      userMessage: "bad key",
      audience: "user",
    });
    expect(classifyProviderError(own)).toBe(own);
  });
});
