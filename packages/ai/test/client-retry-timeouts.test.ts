import { PerfTrace } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHttpModelClient } from "../src/client.js";
import { parseGeminiError } from "../src/codecs/google-genai.js";
import { parseOpenAIChatError } from "../src/codecs/openai-chat.js";
import { streamWithRetryAndFallback } from "../src/error-taxonomy.js";
import { retryAfterSeconds } from "../src/http-guard.js";
import { attachRequestPerf } from "../src/perf-context.js";
import { deepseekProvider } from "../src/providers/deepseek.js";
import { ollamaProvider } from "../src/providers/ollama.js";
import { calculateBackoffMs } from "../src/retry.js";
import type { NormalizedRequest, StreamEvent } from "../src/types.js";

// P06-T02: Retry-After is honored, Gemini per-minute 429s retry while per-day
// quotas do not, and stalled connections / streams time out as retryable.

const req: NormalizedRequest = {
  model: {
    id: "deepseek/deepseek-chat",
    name: "DeepSeek Chat",
    provider: "deepseek",
    family: "openai-chat",
    contextWindow: 128000,
    maxOutput: 8192,
    caps: { tools: true, parallelTools: true, reasoning: false },
  },
  system: [],
  messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "hi" }] }],
  tools: [],
  toolChoice: "auto",
  maxOutputTokens: 256,
  metadata: { sessionId: "s1", agentId: "main", role: "main" },
};

const okSse =
  'data: {"id":"c1","model":"deepseek-chat","choices":[{"index":0,"delta":{"content":"ok"}}]}\n\n' +
  'data: {"id":"c1","model":"deepseek-chat","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
  "data: [DONE]\n\n";

function client(
  fetchFn: typeof fetch,
  extra: { connectTimeoutMs?: number; idleTimeoutMs?: number } = {},
) {
  return createHttpModelClient({
    resolvedProvider: { def: deepseekProvider, apiKey: "sk-test", headers: {} },
    fetchFn,
    ...extra,
  });
}

async function drain(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const e of stream) events.push(e);
  return events;
}

describe("retryAfterSeconds (P06-T02)", () => {
  it("prefers retry-after-ms, then retry-after, then Gemini retryDelay", () => {
    const both = new Headers({ "retry-after-ms": "1500", "retry-after": "9" });
    expect(retryAfterSeconds(both, "")).toBe(1.5);
    expect(retryAfterSeconds(new Headers({ "retry-after": "2" }), "")).toBe(2);
    const gemini = JSON.stringify({
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "36s" }],
      },
    });
    expect(retryAfterSeconds(new Headers(), gemini)).toBe(36);
    expect(retryAfterSeconds(new Headers(), "not json")).toBeUndefined();
  });

  it("reads an HTTP-date retry-after", () => {
    const at = new Date(Date.now() + 10_000).toUTCString();
    const sec = retryAfterSeconds(new Headers({ "retry-after": at }), "");
    expect(sec).toBeGreaterThan(8);
    expect(sec).toBeLessThanOrEqual(10);
  });

  it("caps a provider hint at 60s", () => {
    expect(calculateBackoffMs(0, 90)).toBe(60_000);
    expect(calculateBackoffMs(0, 1.5)).toBe(1500);
  });
});

describe("HTTP retry and timeouts (P06-T02)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits at least the retry-after delay after a 429, then succeeds", async () => {
    const callTimes: number[] = [];
    const fetchFn: typeof fetch = async () => {
      callTimes.push(Date.now());
      if (callTimes.length === 1) {
        return new Response('{"error":{"message":"slow down"}}', {
          status: 429,
          headers: { "retry-after": "2" },
        });
      }
      return new Response(okSse, { status: 200 });
    };
    const delays: number[] = [];
    const done = drain(
      streamWithRetryAndFallback({
        modelClient: client(fetchFn),
        request: req,
        onRetry: (_a, delayMs) => delays.push(delayMs),
      }),
    );
    await vi.advanceTimersByTimeAsync(1999);
    expect(callTimes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const events = await done;

    expect(delays).toEqual([2000]);
    expect(callTimes).toHaveLength(2);
    expect((callTimes[1] ?? 0) - (callTimes[0] ?? 0)).toBeGreaterThanOrEqual(2000);
    expect(events.some((e) => e.type === "end")).toBe(true);
  });

  it("aborts a body that never yields with a retryable PROVIDER_STREAM_IDLE", async () => {
    let aborted = false;
    const fetchFn: typeof fetch = async (_url, init) => {
      init?.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      const body = {
        [Symbol.asyncIterator]() {
          return { next: () => new Promise<IteratorResult<Uint8Array>>(() => {}) };
        },
      };
      return { ok: true, status: 200, headers: new Headers(), body } as unknown as Response;
    };
    const done = drain(client(fetchFn, { idleTimeoutMs: 5000 }).stream(req));
    const check = expect(done).rejects.toMatchObject({
      code: "PROVIDER_STREAM_IDLE",
      retryable: true,
    });
    await vi.advanceTimersByTimeAsync(5000);
    await check;
    expect(aborted).toBe(true);
  });

  it("a chunk resets the idle watchdog", async () => {
    const fetchFn: typeof fetch = async () => {
      async function* body(): AsyncIterable<string> {
        yield 'data: {"id":"c1","model":"m","choices":[{"index":0,"delta":{"content":"a"}}]}\n\n';
        await new Promise((r) => setTimeout(r, 4000));
        yield okSse;
      }
      return { ok: true, status: 200, headers: new Headers(), body: body() } as unknown as Response;
    };
    const done = drain(client(fetchFn, { idleTimeoutMs: 5000 }).stream(req));
    await vi.advanceTimersByTimeAsync(4000);
    const events = await done;
    expect(events.some((e) => e.type === "end")).toBe(true);
  });

  it("times out a request whose headers never arrive", async () => {
    const fetchFn: typeof fetch = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    const done = drain(client(fetchFn, { connectTimeoutMs: 3000 }).stream(req));
    const check = expect(done).rejects.toMatchObject({
      code: "PROVIDER_RETRYABLE",
      retryable: true,
    });
    await vi.advanceTimersByTimeAsync(3000);
    await check;
  });

  it("default limits let a hosted model think for 45s before its headers (CLI-R01)", async () => {
    // Hosted APIs often send headers only with the first token; a thinking model can be
    // silent that long without being unreachable.
    const fetchFn: typeof fetch = () =>
      new Promise<Response>((resolve) =>
        setTimeout(() => {
          async function* body(): AsyncIterable<string> {
            yield okSse;
          }
          resolve({ ok: true, status: 200, headers: new Headers(), body: body() } as never);
        }, 45_000),
      );
    const done = drain(client(fetchFn).stream(req));
    await vi.advanceTimersByTimeAsync(45_000);
    const events = await done;
    expect(events.some((e) => e.type === "end")).toBe(true);
  });

  it("a caller abort is not reported as a timeout", async () => {
    const ac = new AbortController();
    const fetchFn: typeof fetch = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("user aborted")));
      });
    const done = drain(client(fetchFn).stream(req, ac.signal));
    const check = expect(done).rejects.toThrow("user aborted");
    ac.abort();
    await check;
  });
});

describe("status classification (P06-T02)", () => {
  it("chat treats 408, 409 and 529 as retryable", () => {
    for (const status of [408, 409, 529]) {
      expect(parseOpenAIChatError(status, '{"error":{"message":"x"}}').retryable).toBe(true);
    }
    expect(parseOpenAIChatError(400, '{"error":{"message":"bad"}}').retryable).toBe(false);
  });

  it("gemini 429 per-minute is retryable; per-day quota is not", () => {
    const perMinute = JSON.stringify({
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        message: "You exceeded your current quota.",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.QuotaFailure",
            violations: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier" }],
          },
        ],
      },
    });
    expect(parseGeminiError(429, perMinute).retryable).toBe(true);

    const perDay = perMinute.replace("PerMinute", "PerDay");
    const err = parseGeminiError(429, perDay);
    expect(err.retryable).toBe(false);
    expect(err.userMessage).toBe("Daily free-tier quota exhausted for this model.");
  });
});

describe("first-chunk, inter-chunk, total timeouts and retry cap", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("aborts a hosted response that sends headers then stalls before the first chunk at 120s (CLI-R01)", async () => {
    const fetchFn: typeof fetch = async () => {
      const body = {
        [Symbol.asyncIterator]() {
          return { next: () => new Promise<IteratorResult<Uint8Array>>(() => {}) };
        },
      };
      return { ok: true, status: 200, headers: new Headers(), body } as unknown as Response;
    };
    const done = drain(client(fetchFn).stream(req));
    const check = expect(done).rejects.toMatchObject({
      code: "PROVIDER_STREAM_IDLE",
      retryable: true,
    });
    await vi.advanceTimersByTimeAsync(119_999);
    await vi.advanceTimersByTimeAsync(1);
    await check;
  });

  it("allows slow local inference (ollama) up to 120s before first chunk by default", async () => {
    const fetchFn: typeof fetch = async () => {
      async function* body(): AsyncIterable<string> {
        await new Promise((r) => setTimeout(r, 45_000));
        yield '{"message":{"role":"assistant","content":"ok"},"done":false}\n';
        yield '{"done":true,"prompt_eval_count":5,"eval_count":2}\n';
      }
      return { ok: true, status: 200, headers: new Headers(), body: body() } as unknown as Response;
    };
    const localClient = createHttpModelClient({
      resolvedProvider: { def: ollamaProvider, headers: {} },
      fetchFn,
    });
    const localReq: NormalizedRequest = {
      ...req,
      model: { ...req.model, id: "ollama/llama3", provider: "ollama" },
    };
    const done = drain(localClient.stream(localReq));
    await vi.advanceTimersByTimeAsync(45_000);
    const events = await done;
    expect(events.some((e) => e.type === "text.delta" && e.text === "ok")).toBe(true);
  });

  it("separates short firstChunkTimeoutMs from longer inter-chunk idleTimeoutMs", async () => {
    const fetchFn: typeof fetch = async () => {
      async function* body(): AsyncIterable<string> {
        yield 'data: {"id":"c1","model":"m","choices":[{"index":0,"delta":{"content":"a"}}]}\n\n';
        await new Promise((r) => setTimeout(r, 4000));
        yield okSse;
      }
      return { ok: true, status: 200, headers: new Headers(), body: body() } as unknown as Response;
    };
    const done = drain(
      client(fetchFn, { firstChunkTimeoutMs: 500, idleTimeoutMs: 5000 } as never).stream(req),
    );
    await vi.advanceTimersByTimeAsync(4000);
    const events = await done;
    expect(events.some((e) => e.type === "end")).toBe(true);
  });

  it("caps timeout stall retries at 1 before falling back or failing (CLI-R01)", async () => {
    let calls = 0;
    const fetchFn: typeof fetch = async () => {
      calls++;
      const body = {
        [Symbol.asyncIterator]() {
          return { next: () => new Promise<IteratorResult<Uint8Array>>(() => {}) };
        },
      };
      return { ok: true, status: 200, headers: new Headers(), body } as unknown as Response;
    };
    const perf = new PerfTrace(true);
    const tracedReq = { ...req };
    attachRequestPerf(tracedReq, perf);

    const done = drain(
      streamWithRetryAndFallback({
        modelClient: client(fetchFn, { firstChunkTimeoutMs: 100 } as never),
        request: tracedReq,
        routing: { retryBaseMs: 50, retryCapMs: 50 },
        perf,
      }),
    );
    const check = expect(done).rejects.toMatchObject({ code: "PROVIDER_STREAM_IDLE" });
    await vi.advanceTimersByTimeAsync(2000);
    await check;
    expect(calls).toBe(2); // 1 initial attempt + 1 timeout retry
    expect(perf.summary().counters.retryCount).toBe(1);
  });
});
