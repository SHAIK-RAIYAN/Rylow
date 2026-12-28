import type { NormalizedRequest, StreamEvent } from "@rylow/ai";
import { ErrorCode } from "@rylow/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { sharedBreaker } from "../src/breaker.js";
import {
  classifyProviderError,
  repairRequestOn400,
  streamWithRetryAndFallback,
} from "../src/error-taxonomy.js";

describe("Error Taxonomy & Provider Mapping (M2-T13)", () => {
  it("classifies HTTP 401 and 403 as PROVIDER_AUTH", () => {
    const err401 = classifyProviderError({ status: 401, message: "Invalid API key" });
    expect(err401.code).toBe(ErrorCode.PROVIDER_AUTH);
    expect(err401.class).toBe("auth");
    expect(err401.retryable).toBe(false);
    expect(err401.userMessage).toContain("API key was rejected");

    const err403 = classifyProviderError({ status: 403, message: "Forbidden" });
    expect(err403.code).toBe(ErrorCode.PROVIDER_AUTH);
  });

  it('a rate limit says what happened, not "Backing off..." (CLI-R07)', () => {
    const err = classifyProviderError(
      { status: 429, message: "Rate limit exceeded" },
      { provider: "groq" },
    );
    expect(err.userMessage).toBe(
      "Rate limit reached on provider 'groq' (HTTP 429). Wait a minute, or switch model.",
    );
    const down = classifyProviderError(
      { status: 503, message: "overloaded" },
      { provider: "groq" },
    );
    expect(down.userMessage).not.toContain("Retrying");
  });

  it("names a fix that works outside the app, and reads a bad-key 400 as auth (CLI-R05)", () => {
    const named = classifyProviderError(
      { status: 401, message: "Invalid API key" },
      { provider: "groq" },
    );
    expect(named.userMessage).toContain("Set GROQ_API_KEY, or run: rylow auth login groq");
    expect(named.userMessage).not.toContain("/login");
    // xAI and Google answer a wrong key with HTTP 400.
    const xai = classifyProviderError(
      {
        status: 400,
        message: "Incorrect API key provided. You can obtain an API key from https://console.x.ai.",
      },
      { provider: "xai" },
    );
    expect(xai.code).toBe(ErrorCode.PROVIDER_AUTH);
    expect(xai.userMessage).toContain("XAI_API_KEY");
    // Any other 400 stays a request error.
    expect(classifyProviderError({ status: 400, message: "bad field" }).code).toBe(
      ErrorCode.PROVIDER_REQUEST,
    );
  });

  it("classifies HTTP 402 and quota/balance errors as PROVIDER_QUOTA", () => {
    const err402 = classifyProviderError({ status: 402, message: "Payment required" });
    expect(err402.code).toBe(ErrorCode.PROVIDER_QUOTA);
    expect(err402.class).toBe("budget");
    expect(err402.retryable).toBe(false);

    const errCredits = classifyProviderError(new Error("Insufficient credits remaining"));
    expect(errCredits.code).toBe(ErrorCode.PROVIDER_QUOTA);
  });

  it("classifies HTTP 404 as PROVIDER_MODEL_NOT_FOUND", () => {
    const err404 = classifyProviderError({ status: 404, message: "Model not found" });
    expect(err404.code).toBe(ErrorCode.PROVIDER_MODEL_NOT_FOUND);
    expect(err404.retryable).toBe(false);
    expect(err404.userMessage).toContain("rylow model refresh");
  });

  it("classifies HTTP 429, 500-504, 529 and network resets as PROVIDER_RETRYABLE", () => {
    const err429 = classifyProviderError({ status: 429, message: "Rate limit exceeded" });
    expect(err429.code).toBe(ErrorCode.PROVIDER_RETRYABLE);
    expect(err429.retryable).toBe(true);

    const err503 = classifyProviderError({ status: 503, message: "Service unavailable" });
    expect(err503.code).toBe(ErrorCode.PROVIDER_RETRYABLE);
    expect(err503.retryable).toBe(true);

    const errReset = classifyProviderError(new Error("read ECONNRESET"));
    expect(errReset.code).toBe(ErrorCode.PROVIDER_RETRYABLE);
    expect(errReset.retryable).toBe(true);
  });

  it("classifies HTTP 400 context length errors as CONTEXT_OVERFLOW", () => {
    const errCtx = classifyProviderError({
      status: 400,
      message: "Context length exceeded. Maximum context is 128000 tokens",
    });
    expect(errCtx.code).toBe(ErrorCode.CONTEXT_OVERFLOW);
    expect(errCtx.class).toBe("context");
    expect(errCtx.retryable).toBe(false);
  });

  it("classifies HTTP 400 unsupported parameter errors as PROVIDER_REQUEST_PARAM", () => {
    const errParam = classifyProviderError({
      status: 400,
      message: "Unsupported parameter: stop is not supported for reasoning models",
    });
    expect(errParam.code).toBe(ErrorCode.PROVIDER_REQUEST_PARAM);
    expect(errParam.class).toBe("provider");
  });

  it("classifies general HTTP 400 errors as PROVIDER_REQUEST", () => {
    const errBad = classifyProviderError({
      status: 400,
      message: "Malformed JSON payload",
    });
    expect(errBad.code).toBe(ErrorCode.PROVIDER_REQUEST);
    expect(errBad.audience).toBe("both");
  });

  it("classifies content filter / refusal as PROVIDER_REFUSAL", () => {
    const errRefusal = classifyProviderError(new Error("Generation blocked by content_filter"));
    expect(errRefusal.code).toBe(ErrorCode.PROVIDER_REFUSAL);
    expect(errRefusal.audience).toBe("both");
  });
});

describe("400 Parameter Auto-Repair (M2-T13)", () => {
  const baseReq: NormalizedRequest = {
    model: {
      id: "mock/test",
      name: "mock/test",
      provider: "mock",
      family: "openai-chat",
      contextWindow: 128000,
      maxOutput: 4096,
      caps: { tools: true, parallelTools: true, reasoning: false },
    },
    system: [],
    messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
    tools: [],
    toolChoice: "none",
    maxOutputTokens: 1000,
    stop: ["\n\nHuman:"],
    presencePenalty: 0.5,
    frequencyPenalty: 0.5,
    temperature: 0.7,
    topP: 0.9,
  };

  it("strips 'stop' parameter when rejected by provider", () => {
    const repair = repairRequestOn400(
      baseReq,
      new Error("stop is not supported on reasoning models"),
    );
    expect(repair.repaired).toBe(true);
    expect(repair.strippedParam).toBe("stop");
    expect(repair.request.stop).toBeUndefined();
    expect(repair.request.presencePenalty).toBe(0.5);
  });

  it("strips 'presencePenalty' when rejected by provider", () => {
    const repair = repairRequestOn400(baseReq, new Error("presence_penalty is not permitted"));
    expect(repair.repaired).toBe(true);
    expect(repair.strippedParam).toBe("presencePenalty");
    expect(repair.request.presencePenalty).toBeUndefined();
  });

  it("strips 'frequencyPenalty' when rejected by provider", () => {
    const repair = repairRequestOn400(
      baseReq,
      new Error("extra fields not permitted: frequency_penalty"),
    );
    expect(repair.repaired).toBe(true);
    expect(repair.strippedParam).toBe("frequencyPenalty");
    expect(repair.request.frequencyPenalty).toBeUndefined();
  });

  it("strips 'temperature' when rejected by provider", () => {
    const repair = repairRequestOn400(baseReq, new Error("temperature is unsupported"));
    expect(repair.repaired).toBe(true);
    expect(repair.strippedParam).toBe("temperature");
    expect(repair.request.temperature).toBeUndefined();
  });

  it("strips 'topP' when rejected by provider", () => {
    const repair = repairRequestOn400(baseReq, new Error("top_p parameter is not supported"));
    expect(repair.repaired).toBe(true);
    expect(repair.strippedParam).toBe("topP");
    expect(repair.request.topP).toBeUndefined();
  });

  it("replays DeepSeek reasoning_content when tools are present without reasoning block", () => {
    const toolReq: NormalizedRequest = {
      ...baseReq,
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: "call_1",
              name: "read_file",
              args: { path: "foo.txt" },
            },
          ],
        },
      ],
    };

    const repair = repairRequestOn400(
      toolReq,
      new Error("reasoning_content must be present when tools are called"),
    );
    expect(repair.repaired).toBe(true);
    expect(repair.strippedParam).toBe("reasoning_content");
    const assistantMsg = repair.request.messages[0];
    expect(assistantMsg?.content[0]?.type).toBe("reasoning");
  });

  it("returns repaired: false when error message is unrecognized", () => {
    const repair = repairRequestOn400(baseReq, new Error("database disk is full"));
    expect(repair.repaired).toBe(false);
  });
});

describe("streamWithRetryAndFallback (M2-T13)", () => {
  afterEach(() => sharedBreaker.reset());

  const testReq: NormalizedRequest = {
    model: {
      id: "mock/primary",
      name: "mock/primary",
      provider: "mock",
      family: "openai-chat",
      contextWindow: 128000,
      maxOutput: 4096,
      caps: { tools: true, parallelTools: true, reasoning: false },
    },
    system: [],
    messages: [{ role: "user", content: [{ type: "text", text: "Test prompt" }] }],
    tools: [],
    toolChoice: "none",
    maxOutputTokens: 1000,
    stop: ["STOP"],
  };

  it("recovers from transient 429 with backoff retry", async () => {
    let callCount = 0;
    const retryCalls: number[] = [];

    const mockClient = {
      async *stream(): AsyncIterable<StreamEvent> {
        callCount++;
        if (callCount === 1) {
          throw { status: 429, message: "Rate limit (retryAfterMs: 5)" };
        }
        yield { type: "start", model: "mock/primary", requestId: "req_1" };
        yield { type: "text.delta", text: "Success after retry!" };
        yield {
          type: "end",
          stopReason: "end_turn",
          message: { id: "msg_1", role: "assistant", content: [] },
        };
      },
    };

    const events: StreamEvent[] = [];
    const stream = streamWithRetryAndFallback({
      modelClient: mockClient,
      request: testReq,
      routing: {
        maxRetries: 3,
        retryBaseMs: 5,
        retryCapMs: 20,
      },
      onRetry: (attempt) => {
        retryCalls.push(attempt);
      },
    });

    for await (const evt of stream) {
      events.push(evt);
    }

    expect(callCount).toBe(2);
    expect(retryCalls).toEqual([1]);
    expect(events.some((e) => e.type === "text.delta" && e.text === "Success after retry!")).toBe(
      true,
    );
  });

  it("performs one-time 400 repair for unsupported stop parameter and succeeds", async () => {
    let callCount = 0;
    let quirkNotified = false;

    const mockClient = {
      async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
        callCount++;
        if (req.stop && req.stop.length > 0) {
          throw { status: 400, message: "stop parameter is not supported by this model" };
        }
        yield { type: "start", model: "mock/primary", requestId: "req_2" };
        yield { type: "text.delta", text: "Success without stop parameter!" };
        yield {
          type: "end",
          stopReason: "end_turn",
          message: { id: "msg_2", role: "assistant", content: [] },
        };
      },
    };

    const events: StreamEvent[] = [];
    const stream = streamWithRetryAndFallback({
      modelClient: mockClient,
      request: testReq,
      onQuirk: (param) => {
        quirkNotified = true;
        expect(param).toBe("stop");
      },
    });

    for await (const evt of stream) {
      events.push(evt);
    }

    expect(callCount).toBe(2);
    expect(quirkNotified).toBe(true);
    expect(
      events.some((e) => e.type === "text.delta" && e.text === "Success without stop parameter!"),
    ).toBe(true);
  });

  it("falls back to secondary model on 429 storm when fallback provider is allowed", async () => {
    const fallbackCalls: string[] = [];

    const clients: Record<string, { stream: () => AsyncIterable<StreamEvent> }> = {
      "mock/primary": {
        // biome-ignore lint/correctness/useYield: mock generator error
        async *stream(): AsyncIterable<StreamEvent> {
          throw { status: 429, message: "Overload (retryAfterMs: 5)" };
        },
      },
      "mock/fallback": {
        async *stream(): AsyncIterable<StreamEvent> {
          yield { type: "start", model: "mock/fallback", requestId: "req_fb" };
          yield { type: "text.delta", text: "Hello from fallback model!" };
          yield {
            type: "end",
            stopReason: "end_turn",
            message: { id: "msg_fb", role: "assistant", content: [] },
          };
        },
      },
    };

    const stream = streamWithRetryAndFallback({
      modelClient: clients["mock/primary"],
      getModelClient: (modelId) => clients[modelId],
      request: testReq,
      routing: {
        fallback: ["mock/fallback"],
        allowedProviders: ["mock"],
        maxRetries: 1,
        retryBaseMs: 5,
        retryCapMs: 10,
      },
      onFallback: (_fromP, _toP, fromM, toM) => {
        fallbackCalls.push(`${fromM} -> ${toM}`);
      },
    });

    const events: StreamEvent[] = [];
    for await (const evt of stream) {
      events.push(evt);
    }

    expect(fallbackCalls).toEqual(["mock/primary -> mock/fallback"]);
    expect(
      events.some((e) => e.type === "text.delta" && e.text === "Hello from fallback model!"),
    ).toBe(true);
  });

  it("skips fallback candidates when provider is not in allowedProviders", async () => {
    let attemptedDisallowed = false;

    const clients: Record<string, { stream: () => AsyncIterable<StreamEvent> }> = {
      "mock/primary": {
        // biome-ignore lint/correctness/useYield: mock generator error
        async *stream(): AsyncIterable<StreamEvent> {
          throw { status: 429, message: "Primary 429" };
        },
      },
      "untrusted/fallback": {
        async *stream(): AsyncIterable<StreamEvent> {
          attemptedDisallowed = true;
          yield { type: "start", model: "untrusted/fallback", requestId: "req_un" };
        },
      },
    };

    const stream = streamWithRetryAndFallback({
      modelClient: clients["mock/primary"],
      getModelClient: (modelId) => clients[modelId],
      request: testReq,
      routing: {
        fallback: ["untrusted/fallback"],
        allowedProviders: ["mock"], // untrusted is not in allowedProviders!
        maxRetries: 1,
        retryBaseMs: 5,
        retryCapMs: 10,
      },
    });

    await expect(async () => {
      for await (const _item of stream) {
        // should fail
      }
    }).rejects.toThrow();

    expect(attemptedDisallowed).toBe(false);
  });

  it("does not fall back on fatal PROVIDER_AUTH (401)", async () => {
    let fallbackCalled = false;

    const mockClient = {
      // biome-ignore lint/correctness/useYield: mock generator error
      async *stream(): AsyncIterable<StreamEvent> {
        throw { status: 401, message: "Unauthorized" };
      },
    };

    const stream = streamWithRetryAndFallback({
      modelClient: mockClient,
      request: testReq,
      routing: {
        fallback: ["mock/fallback"],
        allowedProviders: ["mock"],
      },
      onFallback: () => {
        fallbackCalled = true;
      },
    });

    await expect(async () => {
      for await (const _item of stream) {
        // should fail
      }
    }).rejects.toThrow();

    expect(fallbackCalled).toBe(false);
  });
});
