import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest } from "@rylow/ai";
import { defineToolContract, normalizeModelInfo, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent } from "../src/loop/agent-runner.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";

describe("AgentRunner ModelInfo, Effort & Stop Reasons (P03-T03)", () => {
  let tmpDir: string;
  let registry: ToolRegistry;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-modelinfo-"));
    registry = new ToolRegistry();
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("assigns google-genai family to google/gemini-2.5-flash when modelInfo is omitted", async () => {
    const recorded: NormalizedRequest[] = [];
    const client: ModelClient = {
      async *stream(req) {
        recorded.push(req);
        yield { type: "start", model: req.model.id };
        yield { type: "text.delta", text: "hi" };
        yield {
          type: "end",
          stopReason: "end_turn",
          message: { role: "assistant", content: [{ type: "text", text: "hi" }] },
        };
      },
    };

    const session = await SessionStore.create({
      baseDir: tmpDir,
      projectRoot: tmpDir,
      model: "google/gemini-2.5-flash",
    });

    const outcome = await runAgent(
      {
        prompt: "hi",
        projectRoot: tmpDir,
        session,
        model: "google/gemini-2.5-flash",
      },
      { modelClient: client, toolRegistry: registry },
    );

    expect(outcome.status).toBe("done");
    expect(recorded[0]?.model.family).toBe("google-genai");
    expect(recorded[0]?.model.contextWindow).toBe(32768);
    expect(recorded[0]?.maxOutputTokens).toBe(8192);
    await session.close();
  });

  it("throws MODEL_UNRESOLVED instead of defaulting bare unknown model IDs to openai", async () => {
    const client: ModelClient = {
      async *stream() {
        yield { type: "start", model: "x" };
      },
    };

    await expect(
      runAgent(
        {
          prompt: "hi",
          projectRoot: tmpDir,
          model: "mystery-unknown-model",
        },
        { modelClient: client, toolRegistry: registry },
      ),
    ).rejects.toMatchObject({ code: "MODEL_UNRESOLVED" });
  });

  it("forwards modelInfo.maxOutput and only forwards effort when supported", async () => {
    const recorded: NormalizedRequest[] = [];
    const client: ModelClient = {
      async *stream(req) {
        recorded.push(req);
        yield { type: "start", model: req.model.id };
        yield {
          type: "end",
          stopReason: "end_turn",
          message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
        };
      },
    };

    const reasoningModel = normalizeModelInfo({
      ref: "anthropic/claude-sonnet-5-5",
      family: "anthropic-messages",
      contextWindow: 1000000,
      maxOutput: 32000,
      caps: {
        tools: true,
        parallelTools: true,
        reasoning: {
          param: "output_config.effort",
          levels: { low: "low", medium: "medium", high: "high", max: "max" },
          default: "medium",
          canDisable: false,
          crossModelReplay: false,
        },
      },
    });

    await runAgent(
      {
        prompt: "test reasoning",
        projectRoot: tmpDir,
        model: "anthropic/claude-sonnet-5-5",
        modelInfo: reasoningModel,
        effort: "high",
      },
      { modelClient: client, toolRegistry: registry },
    );

    const noReasoningModel = normalizeModelInfo({
      ref: "openai/gpt-4o",
      family: "openai-chat",
      contextWindow: 128000,
      maxOutput: 32000,
      caps: {
        tools: true,
        parallelTools: true,
        reasoning: false,
      },
    });

    await runAgent(
      {
        prompt: "test non-reasoning",
        projectRoot: tmpDir,
        model: "openai/gpt-4o",
        modelInfo: noReasoningModel,
        effort: "high",
      },
      { modelClient: client, toolRegistry: registry },
    );

    expect(recorded[0]?.maxOutputTokens).toBe(32000);
    expect(recorded[0]?.effort).toBe("high");
    expect(recorded[1]?.maxOutputTokens).toBe(32000);
    expect(recorded[1]?.effort).toBeUndefined();
  });

  it("triggers one continuation request on max_tokens text-only response", async () => {
    const recorded: NormalizedRequest[] = [];
    let callIdx = 0;
    const client: ModelClient = {
      async *stream(req) {
        recorded.push(req);
        callIdx += 1;
        yield { type: "start", model: req.model.id };
        if (callIdx === 1) {
          yield {
            type: "end",
            stopReason: "max_tokens",
            message: { role: "assistant", content: [{ type: "text", text: "Part 1 " }] },
          };
        } else {
          yield {
            type: "end",
            stopReason: "end_turn",
            message: { role: "assistant", content: [{ type: "text", text: "Part 2" }] },
          };
        }
      },
    };

    const outcome = await runAgent(
      {
        prompt: "Write a long reply",
        projectRoot: tmpDir,
        model: "google/gemini-2.5-flash",
      },
      { modelClient: client, toolRegistry: registry },
    );

    expect(outcome.status).toBe("done");
    expect(recorded).toHaveLength(2);
    const lastUserMsg = recorded[1]?.messages.at(-1);
    expect(lastUserMsg?.role).toBe("user");
    expect(lastUserMsg?.content[0]).toMatchObject({
      type: "text",
      text: "Continue exactly where you stopped. Do not repeat what you already wrote.",
    });
    expect(outcome.finalAnswer).toBe("Part 2");
  });

  it("rejects truncated tool calls on max_tokens with TOOL_ARGS_TRUNCATED instead of executing them", async () => {
    let executed = false;
    registry.register({
      contract: defineToolContract({
        name: "edit_file",
        description: "Edits a file",
        inputSchema: z.object({ path: z.string() }),
        outputSchema: z.object({ ok: z.boolean() }),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: async () => {
        executed = true;
        return { ok: true, data: { ok: true } };
      },
    });

    let callIdx = 0;
    const client: ModelClient = {
      async *stream(req) {
        callIdx += 1;
        yield { type: "start", model: req.model.id };
        if (callIdx === 1) {
          yield {
            type: "end",
            stopReason: "max_tokens",
            message: {
              role: "assistant",
              content: [{ type: "tool_call", id: "tc_1", name: "edit_file", args: { path: "a" } }],
            },
          };
        } else {
          yield {
            type: "end",
            stopReason: "end_turn",
            message: { role: "assistant", content: [{ type: "text", text: "Done smaller." }] },
          };
        }
      },
    };

    const events: RylowEvent[] = [];
    const outcome = await runAgent(
      {
        prompt: "Edit file",
        projectRoot: tmpDir,
        model: "google/gemini-2.5-flash",
        onEvent: (e) => events.push(e),
      },
      { modelClient: client, toolRegistry: registry },
    );

    expect(outcome.status).toBe("done");
    expect(executed).toBe(false);
    expect(
      events.some(
        (e) =>
          e.type === "tool.failed" &&
          e.data.code === "TOOL_ARGS_TRUNCATED" &&
          e.data.error.includes("TOOL_ARGS_TRUNCATED"),
      ),
    ).toBe(true);
  });

  it("raises error when provider stream ends without an end event", async () => {
    const client: ModelClient = {
      async *stream(req) {
        yield { type: "start", model: req.model.id };
        yield { type: "text.delta", text: "partial..." };
        // dropped connection, no end event
      },
    };

    const events: RylowEvent[] = [];
    const outcome = await runAgent(
      {
        prompt: "hi",
        projectRoot: tmpDir,
        model: "google/gemini-2.5-flash",
        onEvent: (e) => events.push(e),
      },
      { modelClient: client, toolRegistry: registry },
    );

    expect(outcome.status).toBe("error");
    expect(outcome.exitCode).toBe(1);
    expect(
      events.some(
        (e) =>
          e.type === "error.raised" &&
          e.data.error.code === "PROVIDER_STREAM_TRUNCATED" &&
          e.data.error.retryable === true,
      ),
    ).toBe(true);
  });
});
