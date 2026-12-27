import { ErrorCode } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { CircuitBreaker } from "../src/breaker.js";
import {
  classifyProviderError,
  networkErrorCode,
  streamErrorStatus,
  streamWithRetryAndFallback,
} from "../src/error-taxonomy.js";
import { withRetryAfter } from "../src/http-guard.js";
import { calculateBackoffMs, sleep } from "../src/retry.js";
import type { ModelClient, ModelInfo, NormalizedRequest, StreamEvent } from "../src/types.js";

function info(id: string, over: Partial<ModelInfo> = {}): ModelInfo {
  return {
    id,
    name: id,
    provider: id.split("/")[0] ?? "p",
    family: "openai-chat",
    contextWindow: 100_000,
    maxOutput: 8_000,
    caps: { tools: true, parallelTools: true, reasoning: false },
    ...over,
  };
}

function req(model: ModelInfo, over: Partial<NormalizedRequest> = {}): NormalizedRequest {
  return {
    model,
    system: [],
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    tools: [],
    toolChoice: "none",
    maxOutputTokens: 4_000,
    ...over,
  } as NormalizedRequest;
}

const END: StreamEvent = {
  type: "end",
  stopReason: "end_turn",
  message: { id: "m", role: "assistant", content: [] },
};

async function drain(it: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe("error classification v2", () => {
  it("treats OpenAI insufficient_quota 429 as terminal quota, not a rate limit", () => {
    const e = classifyProviderError({
      status: 429,
      code: "insufficient_quota",
      message: "You exceeded your current quota, please check your plan",
    });
    expect(e.code).toBe(ErrorCode.PROVIDER_QUOTA);
    expect(e.retryable).toBe(false);
  });

  it("matches the quota error code even when the message has no known wording", () => {
    const e = classifyProviderError({
      status: 429,
      code: "billing_hard_limit_reached",
      message: "x",
    });
    expect(e.code).toBe(ErrorCode.PROVIDER_QUOTA);
  });

  it("maps Anthropic usage-limit wording to quota", () => {
    const e = classifyProviderError({
      status: 429,
      message: "You have reached your specified API usage limits.",
    });
    expect(e.code).toBe(ErrorCode.PROVIDER_QUOTA);
  });

  it("still retries a plain 429", () => {
    const e = classifyProviderError({ status: 429, message: "Too many requests" });
    expect(e.retryable).toBe(true);
  });

  it("maps 413 to context overflow", () => {
    const e = classifyProviderError({ status: 413, message: "request_too_large" });
    expect(e.code).toBe(ErrorCode.CONTEXT_OVERFLOW);
  });

  it("maps a 422 to a plain request error instead of an internal one", () => {
    const e = classifyProviderError({ status: 422, message: "Unprocessable" });
    expect(e.code).toBe(ErrorCode.PROVIDER_REQUEST);
    expect(e.retryable).toBe(false);
  });

  it("maps stream error codes to the HTTP status they stand for", () => {
    expect(streamErrorStatus("context_length_exceeded")).toBe(400);
    expect(streamErrorStatus("insufficient_quota")).toBe(402);
    const overflow = classifyProviderError({
      status: streamErrorStatus("context_length_exceeded"),
      message: "This model's maximum context length is 8192 tokens",
    });
    expect(overflow.code).toBe(ErrorCode.CONTEXT_OVERFLOW);
  });

  it("detects Gemini input-token overflow wording", () => {
    const e = classifyProviderError({
      status: 400,
      message:
        "The input token count (2000000) exceeds the maximum number of tokens allowed (1048576).",
    });
    expect(e.code).toBe(ErrorCode.CONTEXT_OVERFLOW);
  });

  it("walks the cause chain for network codes", () => {
    const err = new TypeError("fetch failed", {
      cause: new Error("socket", { cause: Object.assign(new Error("x"), { code: "ECONNRESET" }) }),
    });
    expect(networkErrorCode(err)).toBe("ECONNRESET");
    expect(classifyProviderError(err).retryable).toBe(true);
    const unreachable = new TypeError("fetch failed", {
      cause: Object.assign(new Error("x"), { code: "ENOTFOUND" }),
    });
    expect(classifyProviderError(unreachable).retryable).toBe(false);
  });

  it("honors x-should-retry: false", () => {
    const err = classifyProviderError({ status: 500, message: "boom" });
    expect(err.retryable).toBe(true);
    withRetryAfter(err, new Headers({ "x-should-retry": "false" }), undefined);
    expect(err.retryable).toBe(false);
  });
});

describe("backoff and sleep", () => {
  it("treats a wait above 300s as a quota window", () => {
    expect(() => calculateBackoffMs(0, "301")).toThrowError(/exceeds max allowed wait/);
    try {
      calculateBackoffMs(0, "400");
    } catch (e) {
      expect((e as { code: string }).code).toBe(ErrorCode.PROVIDER_QUOTA);
    }
    expect(calculateBackoffMs(0, "200")).toBe(60_000);
  });

  it("sleep rejects for an aborted signal and leaves no abort listener behind", async () => {
    const aborted = AbortSignal.abort();
    await expect(sleep(10, aborted)).rejects.toMatchObject({ code: ErrorCode.CANCELLED });

    const ac = new AbortController();
    let added = 0;
    let removed = 0;
    const add = ac.signal.addEventListener.bind(ac.signal);
    const remove = ac.signal.removeEventListener.bind(ac.signal);
    ac.signal.addEventListener = ((...a: Parameters<typeof add>) => {
      added++;
      return add(...a);
    }) as typeof add;
    ac.signal.removeEventListener = ((...a: Parameters<typeof remove>) => {
      removed++;
      return remove(...a);
    }) as typeof remove;
    await sleep(1, ac.signal);
    expect(added).toBe(1);
    expect(removed).toBe(1);
  });
});

describe("fallback chain", () => {
  const primary = info("a/primary", {
    caps: { tools: true, parallelTools: true, reasoning: false },
  });
  const failing: ModelClient = {
    // biome-ignore lint/correctness/useYield: always fails
    async *stream() {
      throw { status: 402, message: "Insufficient Balance" };
    },
  };

  function clientFor(models: Record<string, ModelClient>): (id: string) => ModelClient {
    return (id) => models[id] ?? failing;
  }

  it("switches at once on a quota error and swaps caps, family and limits", async () => {
    const fb = info("b/fallback", {
      family: "anthropic-messages",
      contextWindow: 200_000,
      maxOutput: 2_000,
      caps: { tools: true, parallelTools: true, reasoning: { levels: { low: "low" } } as never },
    });
    const seen: NormalizedRequest[] = [];
    const ok: ModelClient = {
      async *stream(r) {
        seen.push(r);
        yield { type: "start", model: r.model.id };
        yield END;
      },
    };
    const switched: string[] = [];
    const events = await drain(
      streamWithRetryAndFallback({
        modelClient: failing,
        getModelClient: clientFor({ "b/fallback": ok }),
        request: req(primary, { effort: "high" }),
        routing: { fallback: ["b/fallback"] },
        resolveModel: (ref) => (ref === "b/fallback" ? fb : undefined),
        breaker: new CircuitBreaker(),
        onFallback: (_f, to) => {
          switched.push(to);
        },
      }),
    );
    expect(events.at(-1)?.type).toBe("end");
    expect(switched).toEqual(["b"]);
    const r = seen[0];
    expect(r?.model.family).toBe("anthropic-messages");
    expect(r?.model.contextWindow).toBe(200_000);
    expect(r?.maxOutputTokens).toBe(2_000);
    // "high" is not in the fallback's mapping: dropped instead of sent wrong
    expect(r?.effort).toBeUndefined();
  });

  it("skips a candidate without tools when the request uses tools", async () => {
    const noTools = info("b/notools", {
      caps: { tools: false, parallelTools: false, reasoning: false },
    });
    const good = info("c/good");
    const ok: ModelClient = {
      async *stream(r) {
        yield { type: "start", model: r.model.id };
        yield END;
      },
    };
    const to: string[] = [];
    await drain(
      streamWithRetryAndFallback({
        modelClient: failing,
        getModelClient: clientFor({ "c/good": ok }),
        request: req(primary, {
          tools: [{ name: "t", description: "d", inputSchema: {} }],
          toolChoice: "auto",
        }),
        routing: { fallback: ["b/notools", "c/good"] },
        resolveModel: (ref) => ({ "b/notools": noTools, "c/good": good })[ref],
        breaker: new CircuitBreaker(),
        onFallback: (_f, _t, _fm, m) => {
          to.push(m);
        },
      }),
    );
    expect(to).toEqual(["c/good"]);
  });

  it("refuses a fallback in a much higher cost class unless allowed", async () => {
    const cheap = info("a/cheap", { pricing: { outputPerM: 1 } as never });
    const pricey = info("b/pricey", { pricing: { outputPerM: 30 } as never });
    const run = (allow: boolean) =>
      drain(
        streamWithRetryAndFallback({
          modelClient: failing,
          getModelClient: clientFor({
            "b/pricey": {
              async *stream() {
                yield END;
              },
            },
          }),
          request: req(cheap),
          routing: { fallback: ["b/pricey"], allowCostIncrease: allow },
          resolveModel: () => pricey,
          breaker: new CircuitBreaker(),
        }),
      );
    await expect(run(false)).rejects.toMatchObject({ code: ErrorCode.PROVIDER_QUOTA });
    await expect(run(true)).resolves.toBeTruthy();
  });

  it("on context overflow only moves to a larger window, else surfaces the overflow", async () => {
    const overflow: ModelClient = {
      // biome-ignore lint/correctness/useYield: always fails
      async *stream() {
        throw { status: 400, message: "maximum context length exceeded" };
      },
    };
    const smaller = info("b/small", { contextWindow: 50_000 });
    await expect(
      drain(
        streamWithRetryAndFallback({
          modelClient: overflow,
          request: req(primary),
          routing: { fallback: ["b/small"] },
          resolveModel: () => smaller,
          breaker: new CircuitBreaker(),
        }),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.CONTEXT_OVERFLOW });

    const bigger = info("b/big", { contextWindow: 1_000_000 });
    const events = await drain(
      streamWithRetryAndFallback({
        modelClient: overflow,
        getModelClient: (id) =>
          id === "b/big"
            ? {
                async *stream() {
                  yield END;
                },
              }
            : overflow,
        request: req(primary),
        routing: { fallback: ["b/big"] },
        resolveModel: () => bigger,
        breaker: new CircuitBreaker(),
      }),
    );
    expect(events.at(-1)?.type).toBe("end");
  });

  it("does not fall back on auth errors", async () => {
    const auth: ModelClient = {
      // biome-ignore lint/correctness/useYield: always fails
      async *stream() {
        throw { status: 401, message: "no" };
      },
    };
    let switched = false;
    await expect(
      drain(
        streamWithRetryAndFallback({
          modelClient: auth,
          request: req(primary),
          routing: { fallback: ["b/x"] },
          resolveModel: () => info("b/x"),
          breaker: new CircuitBreaker(),
          onFallback: () => {
            switched = true;
          },
        }),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.PROVIDER_AUTH });
    expect(switched).toBe(false);
  });

  it("skips an open primary and goes straight to the fallback", async () => {
    let primaryCalls = 0;
    const flaky: ModelClient = {
      // biome-ignore lint/correctness/useYield: always fails
      async *stream() {
        primaryCalls++;
        throw { status: 503, message: "down" };
      },
    };
    const ok: ModelClient = {
      async *stream() {
        yield END;
      },
    };
    const breaker = new CircuitBreaker();
    const run = () =>
      drain(
        streamWithRetryAndFallback({
          modelClient: flaky,
          getModelClient: (id) => (id === "b/ok" ? ok : flaky),
          request: req(primary),
          routing: { fallback: ["b/ok"], maxRetries: 1, retryBaseMs: 1, retryCapMs: 1 },
          resolveModel: () => info("b/ok"),
          breaker,
        }),
      );
    await run();
    expect(primaryCalls).toBe(2); // first try + one retry, then breaker opens
    await run();
    expect(primaryCalls).toBe(2); // second turn never touches the dead primary
  });

  it("resolves a bare fallback id against the current provider, not as a provider name", async () => {
    const seen: string[] = [];
    const ok: ModelClient = {
      async *stream(r) {
        seen.push(`${r.model.provider}:${r.model.id}`);
        yield END;
      },
    };
    await drain(
      streamWithRetryAndFallback({
        modelClient: failing,
        getModelClient: (id) => (id === "bare-model" ? ok : failing),
        request: req(primary),
        routing: { fallback: ["bare-model"], allowedProviders: ["a"] },
        breaker: new CircuitBreaker(),
      }),
    );
    expect(seen).toEqual(["a:bare-model"]);
  });
});
