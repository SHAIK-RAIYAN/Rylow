import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  type ModelClient,
  type NormalizedRequest,
  type StreamEvent,
  sharedBreaker,
} from "@rylow/ai";
import { runAgent, SessionStore, ToolRegistry } from "@rylow/core";
import { ErrorCode, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("Integration Scenario 10: Provider Fallback on 429 Storm & 400 Repair (M2-T13)", () => {
  let tmpDir: string;
  let workspaceRoot: string;
  let sessionsBaseDir: string;

  beforeEach(async () => {
    // The circuit breaker is process-wide: a model tripped by one scenario must not skip the next.
    sharedBreaker.reset();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-scenario-10-"));
    workspaceRoot = path.join(tmpDir, "workspace");
    sessionsBaseDir = path.join(tmpDir, "sessions");
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.mkdir(sessionsBaseDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("falls back from primary to secondary on 429 storm when fallback provider is allowed", async () => {
    const emittedEvents: RylowEvent[] = [];
    let primaryAttempts = 0;
    let fallbackAttempts = 0;

    const clients: Record<string, ModelClient> = {
      "mock/primary": {
        // biome-ignore lint/correctness/useYield: mock generator error
        async *stream(): AsyncIterable<StreamEvent> {
          primaryAttempts++;
          throw { status: 429, message: "Rate limit exceeded (HTTP 429)" };
        },
      },
      "mock/fallback": {
        async *stream(): AsyncIterable<StreamEvent> {
          fallbackAttempts++;
          yield { type: "start", model: "mock/fallback", requestId: "req_fb_1" };
          yield { type: "text.delta", text: "Successfully completed task using fallback model!" };
          yield {
            type: "end",
            stopReason: "end_turn",
            message: {
              id: "msg_fb_1",
              role: "assistant",
              content: [
                {
                  type: "text",
                  text: "Successfully completed task using fallback model!",
                },
              ],
            },
          };
        },
      },
    };

    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      sessionsDir: sessionsBaseDir,
      model: "mock/primary",
      mode: "ask",
    });

    const registry = new ToolRegistry();

    const primaryClient = clients["mock/primary"];
    const fallbackClient = clients["mock/fallback"];
    if (!primaryClient || !fallbackClient) {
      throw new Error("Missing test clients");
    }

    const outcome = await runAgent(
      {
        prompt: "Check system status",
        projectRoot: workspaceRoot,
        session,
        model: "mock/primary",
        routing: {
          fallback: ["mock/fallback"],
          allowedProviders: ["mock"],
          maxRetries: 1,
          retryBaseMs: 5,
          retryCapMs: 10,
        },
        onEvent: (evt) => emittedEvents.push(evt),
      },
      {
        modelClient: primaryClient,
        getModelClient: (modelId) => clients[modelId] ?? fallbackClient,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    expect(outcome.exitCode).toBe(0);
    expect(primaryAttempts).toBe(2); // Initial attempt + 1 retry
    expect(fallbackAttempts).toBe(1);

    // Verify provider.fallback event was emitted
    const fallbackEvt = emittedEvents.find((e) => e.type === "provider.fallback");
    expect(fallbackEvt).toBeDefined();
    expect(fallbackEvt?.data).toMatchObject({
      fromProvider: "mock",
      toProvider: "mock",
    });

    // Verify model in session state was updated
    expect(session.getState().model.main).toBe("mock/fallback");
  });

  it("switches on a quota error using deps.fallbackModels and the fallback's own model info (settings path)", async () => {
    const emittedEvents: RylowEvent[] = [];
    const seen: string[] = [];
    const clients: Record<string, ModelClient> = {
      "mock/primary": {
        // biome-ignore lint/correctness/useYield: mock generator error
        async *stream(): AsyncIterable<StreamEvent> {
          throw { status: 402, message: "Insufficient Balance" };
        },
      },
      "mock/fallback": {
        async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
          seen.push(`${req.model.id}:${req.model.contextWindow}`);
          yield { type: "start", model: "mock/fallback" };
          yield {
            type: "end",
            stopReason: "end_turn",
            message: { id: "m", role: "assistant", content: [{ type: "text", text: "ok" }] },
          };
        },
      },
    };
    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      sessionsDir: sessionsBaseDir,
      model: "mock/primary",
      mode: "ask",
    });
    const outcome = await runAgent(
      {
        prompt: "hi",
        projectRoot: workspaceRoot,
        session,
        model: "mock/primary",
        onEvent: (evt) => emittedEvents.push(evt),
      },
      {
        modelClient: clients["mock/primary"] as ModelClient,
        getModelClient: (id) => clients[id] as ModelClient,
        toolRegistry: new ToolRegistry(),
        fallbackModels: ["mock/fallback"],
        resolveModel: (ref) => ({
          id: ref,
          name: ref,
          provider: "mock",
          family: "openai-chat",
          contextWindow: 777_000,
          maxOutput: 4096,
          caps: { tools: true, parallelTools: true, reasoning: false },
        }),
      },
    );
    expect(outcome.status).toBe("done");
    expect(seen).toEqual(["mock/fallback:777000"]);
    expect(emittedEvents.some((e) => e.type === "provider.fallback")).toBe(true);
  });

  it("still uses deps.fallbackModels when the run's routing names no fallback", async () => {
    const seen: string[] = [];
    const clients: Record<string, ModelClient> = {
      "mock/primary": {
        // biome-ignore lint/correctness/useYield: mock generator error
        async *stream(): AsyncIterable<StreamEvent> {
          throw { status: 402, message: "Insufficient Balance" };
        },
      },
      "mock/fallback": {
        async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
          seen.push(req.model.id);
          yield { type: "start", model: "mock/fallback" };
          yield {
            type: "end",
            stopReason: "end_turn",
            message: { id: "m", role: "assistant", content: [{ type: "text", text: "ok" }] },
          };
        },
      },
    };
    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      sessionsDir: sessionsBaseDir,
      model: "mock/primary",
      mode: "ask",
    });
    const outcome = await runAgent(
      {
        prompt: "hi",
        projectRoot: workspaceRoot,
        session,
        model: "mock/primary",
        routing: { maxRetries: 1 },
      },
      {
        modelClient: clients["mock/primary"] as ModelClient,
        getModelClient: (id) => clients[id] as ModelClient,
        toolRegistry: new ToolRegistry(),
        fallbackModels: ["mock/fallback"],
      },
    );
    expect(outcome.status).toBe("done");
    expect(seen).toEqual(["mock/fallback"]);
  });

  it("blocks fallback when provider is disallowed by routing.allowedProviders, halting with error", async () => {
    const emittedEvents: RylowEvent[] = [];
    let disallowedAttempted = false;

    const clients: Record<string, ModelClient> = {
      "mock/primary": {
        // biome-ignore lint/correctness/useYield: mock generator error
        async *stream(): AsyncIterable<StreamEvent> {
          throw { status: 429, message: "Rate limit storm" };
        },
      },
      "untrusted/disallowed": {
        async *stream(): AsyncIterable<StreamEvent> {
          disallowedAttempted = true;
          yield { type: "start", model: "untrusted/disallowed", requestId: "req_un" };
        },
      },
    };

    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      sessionsDir: sessionsBaseDir,
      model: "mock/primary",
      mode: "ask",
    });

    const registry = new ToolRegistry();

    const primaryClient = clients["mock/primary"];
    if (!primaryClient) {
      throw new Error("Missing primary client");
    }

    const outcome = await runAgent(
      {
        prompt: "Perform operation",
        projectRoot: workspaceRoot,
        session,
        model: "mock/primary",
        routing: {
          fallback: ["untrusted/disallowed"],
          allowedProviders: ["mock"], // untrusted provider is forbidden!
          maxRetries: 1,
          retryBaseMs: 5,
          retryCapMs: 10,
        },
        onEvent: (evt) => emittedEvents.push(evt),
      },
      {
        modelClient: primaryClient,
        getModelClient: (modelId) => clients[modelId],
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("error");
    expect(outcome.exitCode).toBe(1);
    expect(disallowedAttempted).toBe(false);

    // Verify no provider.fallback event was emitted
    const fallbackEvt = emittedEvents.find((e) => e.type === "provider.fallback");
    expect(fallbackEvt).toBeUndefined();

    // Verify error.raised was emitted with PROVIDER_RETRYABLE
    const errorEvt = emittedEvents.find(
      (e) => e.type === "error.raised" && e.data?.error?.code === ErrorCode.PROVIDER_RETRYABLE,
    );
    expect(errorEvt).toBeDefined();
  });

  it("performs 400 unsupported parameter repair on 'stop' and completes task successfully", async () => {
    const emittedEvents: RylowEvent[] = [];
    let attempts = 0;

    const client: ModelClient = {
      async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
        attempts++;
        if (attempts === 1) {
          // Reject stop parameter
          throw {
            status: 400,
            message: "stop parameter is not supported by this reasoning model",
          };
        }

        // Second attempt with stripped stop parameter succeeds
        expect(req.stop).toBeUndefined();
        yield { type: "start", model: req.model.id, requestId: "req_repair" };
        yield { type: "text.delta", text: "Answer generated without stop parameter." };
        yield {
          type: "end",
          stopReason: "end_turn",
          message: {
            id: "msg_repair",
            role: "assistant",
            content: [{ type: "text", text: "Answer generated without stop parameter." }],
          },
        };
      },
    };

    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      sessionsDir: sessionsBaseDir,
      model: "mock/reasoning",
      mode: "ask",
    });

    const registry = new ToolRegistry();

    const outcome = await runAgent(
      {
        prompt: "Reason about the problem",
        projectRoot: workspaceRoot,
        session,
        model: "mock/reasoning",
        stop: ["STOP_TOKEN"],
        onEvent: (evt) => emittedEvents.push(evt),
      },
      {
        modelClient: client,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    expect(outcome.exitCode).toBe(0);
    expect(attempts).toBe(2);

    // Verify error.raised event was emitted for the repaired quirk
    const quirkEvt = emittedEvents.find(
      (e) => e.type === "error.raised" && e.data?.error?.code === ErrorCode.PROVIDER_REQUEST_PARAM,
    );
    expect(quirkEvt).toBeDefined();
    expect(quirkEvt?.data?.error?.userMessage).toContain("Provider quirk repaired");
  });

  it("recovers from a transient 429 via exponential backoff retry without triggering fallback", async () => {
    const emittedEvents: RylowEvent[] = [];
    let attempts = 0;

    const client: ModelClient = {
      async *stream(): AsyncIterable<StreamEvent> {
        attempts++;
        if (attempts === 1) {
          throw { status: 429, message: "Rate limit (retryAfterMs: 5)" };
        }

        yield { type: "start", model: "mock/primary", requestId: "req_transient" };
        yield { type: "text.delta", text: "Recovered on attempt 2!" };
        yield {
          type: "end",
          stopReason: "end_turn",
          message: {
            id: "msg_transient",
            role: "assistant",
            content: [{ type: "text", text: "Recovered on attempt 2!" }],
          },
        };
      },
    };

    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      sessionsDir: sessionsBaseDir,
      model: "mock/primary",
      mode: "ask",
    });

    const registry = new ToolRegistry();

    const outcome = await runAgent(
      {
        prompt: "Query status",
        projectRoot: workspaceRoot,
        session,
        model: "mock/primary",
        routing: {
          fallback: ["mock/fallback"],
          allowedProviders: ["mock"],
          maxRetries: 3,
          retryBaseMs: 5,
          retryCapMs: 15,
        },
        onEvent: (evt) => emittedEvents.push(evt),
      },
      {
        modelClient: client,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    expect(outcome.exitCode).toBe(0);
    expect(attempts).toBe(2);

    // Fallback was never triggered
    const fallbackEvt = emittedEvents.find((e) => e.type === "provider.fallback");
    expect(fallbackEvt).toBeUndefined();
  });
});
