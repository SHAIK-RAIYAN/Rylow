import { ErrorCode, type RylowError } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeRetryAfterSec, createHttpModelClient, withIdleTimeout } from "../src/client.js";
import { parseGeminiError } from "../src/codecs/google-genai.js";
import { parseOpenAIChatError } from "../src/codecs/openai-chat.js";
import { streamWithRetryAndFallback } from "../src/error-taxonomy.js";
import type { NormalizedRequest, ResolvedProvider } from "../src/index.js";

describe("P06-T02: Retry-After, Gemini 429s, and Timeouts", () => {
  describe("computeRetryAfterSec", () => {
    it("parses retry-after-ms header dividing by 1000", () => {
      const headers = new Headers({ "retry-after-ms": "3500" });
      expect(computeRetryAfterSec(headers)).toBe(3.5);
    });

    it("parses retry-after header with seconds integer or string with 's'", () => {
      expect(computeRetryAfterSec(new Headers({ "retry-after": "5" }))).toBe(5);
      expect(computeRetryAfterSec(new Headers({ "retry-after": "10s" }))).toBe(10);
    });

    it("parses retryDelay from Gemini error.details JSON body", () => {
      const body = JSON.stringify({
        error: {
          code: 429,
          status: "RESOURCE_EXHAUSTED",
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.RetryInfo",
              retryDelay: "36s",
            },
          ],
        },
      });
      expect(computeRetryAfterSec(undefined, body)).toBe(36);
    });
  });

  describe("Gemini 429s & Daily Quota", () => {
    it("treats normal Gemini 429 as retryable", () => {
      const body = JSON.stringify({
        error: {
          code: 429,
          message: "Resource has been exhausted (e.g. check quota).",
          status: "RESOURCE_EXHAUSTED",
        },
      });
      const err = parseGeminiError(429, body);
      expect(err.code).toBe(ErrorCode.PROVIDER_QUOTA);
      expect(err.retryable).toBe(true);
    });

    it("treats QuotaFailure violation with PerDay as non-retryable daily quota exhausted", () => {
      const body = JSON.stringify({
        error: {
          code: 429,
          message: "Resource has been exhausted",
          status: "RESOURCE_EXHAUSTED",
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.QuotaFailure",
              violations: [
                {
                  quotaId: "GenerateContentRequestsPerDayPerProjectPerRegion",
                  description: "Daily requests quota exceeded",
                },
              ],
            },
          ],
        },
      });
      const err = parseGeminiError(429, body);
      expect(err.code).toBe(ErrorCode.PROVIDER_QUOTA);
      expect(err.retryable).toBe(false);
      expect(err.userMessage).toBe("Daily free-tier quota exhausted for this model.");
    });
  });

  describe("OpenAI Chat status codes", () => {
    it("treats 408, 409, and 529 as retryable", () => {
      const err408 = parseOpenAIChatError(
        408,
        JSON.stringify({ error: { message: "Request Timeout" } }),
      );
      expect(err408.code).toBe(ErrorCode.PROVIDER_RETRYABLE);
      expect(err408.retryable).toBe(true);

      const err409 = parseOpenAIChatError(409, JSON.stringify({ error: { message: "Conflict" } }));
      expect(err409.code).toBe(ErrorCode.PROVIDER_RETRYABLE);
      expect(err409.retryable).toBe(true);

      const err529 = parseOpenAIChatError(
        529,
        JSON.stringify({ error: { message: "Site Overloaded" } }),
      );
      expect(err529.code).toBe(ErrorCode.PROVIDER_RETRYABLE);
      expect(err529.retryable).toBe(true);
    });
  });

  describe("Mock 429 with retry-after: 2 followed by 200", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("observes delay >= 2000 ms before retrying after 429 with retry-after: 2", async () => {
      let callCount = 0;
      const fakeFetch: typeof fetch = async () => {
        callCount++;
        if (callCount === 1) {
          return new Response(JSON.stringify({ error: { message: "Rate limit reached" } }), {
            status: 429,
            headers: {
              "retry-after": "2",
              "content-type": "application/json",
            },
          });
        }
        return new Response(
          'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\ndata: [DONE]\n\n',
          {
            status: 200,
            headers: {
              "content-type": "text/event-stream",
            },
          },
        );
      };

      const resolvedProvider: ResolvedProvider = {
        def: {
          id: "openai",
          name: "OpenAI",
          family: "openai-chat",
          authType: "bearer",
          apiKeyEnv: "OPENAI_API_KEY",
          baseUrl: "https://api.openai.com/v1",
        },
        apiKey: "sk-test",
      };

      const client = createHttpModelClient({
        resolvedProvider,
        fetchFn: fakeFetch,
      });

      const req: NormalizedRequest = {
        model: {
          id: "gpt-4o",
          name: "GPT-4o",
          provider: "openai",
          family: "openai-chat",
          contextWindow: 128000,
          maxOutput: 4096,
          caps: { tools: true, parallelTools: true, reasoning: false },
        },
        system: [],
        messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "Hi" }] }],
        tools: [],
        toolChoice: "auto",
        effort: "medium",
        metadata: { sessionId: "s1", agentId: "main", role: "main" },
      };

      let retryObservedDelay = 0;
      const eventsPromise = (async () => {
        const evts = [];
        for await (const evt of streamWithRetryAndFallback({
          modelClient: client,
          request: req,
          onRetry: (_attempt, delayMs) => {
            retryObservedDelay = delayMs;
          },
        })) {
          evts.push(evt);
        }
        return evts;
      })();

      // Let initial 429 execute
      await vi.advanceTimersByTimeAsync(100);
      expect(callCount).toBe(1);
      expect(retryObservedDelay).toBeGreaterThanOrEqual(2000);

      // Advance by the retry delay
      await vi.advanceTimersByTimeAsync(retryObservedDelay);
      const events = await eventsPromise;

      expect(callCount).toBe(2);
      expect(events.some((e) => e.type === "text.delta" && e.text === "Hello")).toBe(true);
    });
  });

  describe("Watchdog idle timeout & connect timeout", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("rejects with retryable PROVIDER_STREAM_IDLE when body iterator never yields", async () => {
      async function* neverYield(): AsyncIterable<string> {
        // Keeps waiting forever
        await new Promise(() => {});
      }

      const idleTimeoutMs = 120000;
      const wrapped = withIdleTimeout(neverYield(), idleTimeoutMs);

      let thrownError: RylowError | null = null;
      const runPromise = (async () => {
        try {
          for await (const _ of wrapped) {
            // consume
          }
        } catch (err) {
          thrownError = err as RylowError;
        }
      })();

      // Advance timer by idleTimeoutMs
      await vi.advanceTimersByTimeAsync(idleTimeoutMs + 10);
      await runPromise;

      expect(thrownError).not.toBeNull();
      expect(thrownError?.code).toBe(ErrorCode.PROVIDER_STREAM_IDLE);
      expect(thrownError?.retryable).toBe(true);
    });

    it("rejects with retryable PROVIDER_RETRYABLE when connection times out", async () => {
      const hangingFetch: typeof fetch = async (_url, init) => {
        return new Promise<Response>((_, reject) => {
          if (init?.signal) {
            init.signal.addEventListener("abort", () => {
              const err = new Error("This operation was aborted");
              err.name = "AbortError";
              reject(err);
            });
          }
        });
      };

      const resolvedProvider: ResolvedProvider = {
        def: {
          id: "openai",
          name: "OpenAI",
          family: "openai-chat",
          authType: "bearer",
          apiKeyEnv: "OPENAI_API_KEY",
          baseUrl: "https://api.openai.com/v1",
        },
        apiKey: "sk-test",
      };

      const connectTimeoutMs = 30000;
      const client = createHttpModelClient({
        resolvedProvider,
        fetchFn: hangingFetch,
        connectTimeoutMs,
      });

      const req: NormalizedRequest = {
        model: {
          id: "gpt-4o",
          name: "GPT-4o",
          provider: "openai",
          family: "openai-chat",
          contextWindow: 128000,
          maxOutput: 4096,
          caps: { tools: true, parallelTools: true, reasoning: false },
        },
        system: [],
        messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "Hi" }] }],
        tools: [],
        toolChoice: "auto",
        effort: "medium",
        metadata: { sessionId: "s1", agentId: "main", role: "main" },
      };

      let thrownError: RylowError | null = null;
      const streamPromise = (async () => {
        try {
          for await (const _ of client.stream(req)) {
            // consume
          }
        } catch (err) {
          thrownError = err as RylowError;
        }
      })();

      await vi.advanceTimersByTimeAsync(connectTimeoutMs + 10);
      await streamPromise;

      expect(thrownError).not.toBeNull();
      expect(thrownError?.code).toBe(ErrorCode.PROVIDER_RETRYABLE);
      expect(thrownError?.retryable).toBe(true);
      expect(thrownError?.userMessage).toContain("timed out");
    });
  });
});
