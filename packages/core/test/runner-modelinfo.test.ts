import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, ModelInfo, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { type ContentBlock, defineToolContract, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent } from "../src/loop/agent-runner.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";

type Step =
  | { text: string; stopReason?: "end_turn" | "max_tokens" }
  | {
      toolCall: { id: string; name: string; args: Record<string, unknown> };
      stopReason?: "max_tokens" | "tool_use";
    }
  | { noEnd: true; text: string };

/** Scripted client that records every request it receives. */
function recordingClient(steps: Step[]): { client: ModelClient; requests: NormalizedRequest[] } {
  const requests: NormalizedRequest[] = [];
  let i = 0;
  const client: ModelClient = {
    async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
      requests.push(req);
      const step = steps[i++] ?? { text: "done" };
      yield { type: "start", model: req.model.id };
      if ("noEnd" in step) {
        yield { type: "text.delta", text: step.text };
        return;
      }
      if ("toolCall" in step) {
        const content: ContentBlock[] = [{ type: "tool_call", ...step.toolCall }];
        yield {
          type: "end",
          stopReason: step.stopReason ?? "tool_use",
          message: { role: "assistant", content },
        };
        return;
      }
      yield { type: "text.delta", text: step.text };
      yield {
        type: "end",
        stopReason: step.stopReason ?? "end_turn",
        message: { role: "assistant", content: [{ type: "text", text: step.text }] },
      };
    },
  };
  return { client, requests };
}

const reasoningModel: ModelInfo = {
  id: "anthropic/claude-test",
  name: "claude-test",
  provider: "anthropic",
  family: "anthropic-messages",
  contextWindow: 200000,
  maxOutput: 32000,
  caps: {
    tools: true,
    parallelTools: true,
    reasoning: {
      param: "output_config.effort",
      levels: { minimal: null, low: "low", medium: "medium", high: "high", max: "max" },
      canDisable: false,
      crossModelReplay: false,
    },
  },
};

describe("runAgent model metadata and stop reasons (P03-T03)", () => {
  let root: string;
  let sessions: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-modelinfo-"));
    sessions = path.join(root, ".sessions");
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  async function run(
    steps: Step[],
    input: Partial<Parameters<typeof runAgent>[0]> = {},
    tools = new ToolRegistry(),
  ) {
    const { client, requests } = recordingClient(steps);
    const session = await SessionStore.create({ projectRoot: root, baseDir: sessions });
    const events: RylowEvent[] = [];
    try {
      const outcome = await runAgent(
        {
          prompt: "hi",
          projectRoot: root,
          session,
          model: "google/gemini-2.5-flash",
          checks: { verifyOnFinish: false },
          onEvent: (e) => events.push(e),
          ...input,
        },
        { modelClient: client, toolRegistry: tools },
      );
      return { outcome, requests, events };
    } finally {
      await session.close();
    }
  }

  it("derives the protocol family from the provider registry", async () => {
    const { requests } = await run([{ text: "ok" }]);
    expect(requests[0]?.model.family).toBe("google-genai");
    expect(requests[0]?.model.provider).toBe("google");
    expect(requests[0]?.model.caps.reasoning).toBe(false);
  });

  it("uses modelInfo.maxOutput for maxOutputTokens", async () => {
    const { requests } = await run([{ text: "ok" }], {
      model: reasoningModel.id,
      modelInfo: reasoningModel,
    });
    expect(requests[0]?.maxOutputTokens).toBe(32000);
    expect(requests[0]?.model.contextWindow).toBe(200000);
  });

  it("sends effort only when the model supports that level", async () => {
    const supported = await run([{ text: "ok" }], {
      model: reasoningModel.id,
      modelInfo: reasoningModel,
      effort: "high",
    });
    expect(supported.requests[0]?.effort).toBe("high");

    const unsupportedLevel = await run([{ text: "ok" }], {
      model: reasoningModel.id,
      modelInfo: reasoningModel,
      effort: "minimal",
    });
    expect(unsupportedLevel.requests[0]?.effort).toBeUndefined();

    const noReasoning = await run([{ text: "ok" }], { effort: "high" });
    expect(noReasoning.requests[0]?.effort).toBeUndefined();
  });

  it("refuses a bare model id instead of guessing openai", async () => {
    await expect(run([{ text: "ok" }], { model: "gpt-something" })).rejects.toMatchObject({
      code: "MODEL_UNRESOLVED",
    });
  });

  it("continues once after a text-only max_tokens stop", async () => {
    const { outcome, requests } = await run([
      { text: "first half ", stopReason: "max_tokens" },
      { text: "second half" },
    ]);
    expect(requests).toHaveLength(2);
    const last = requests[1]?.messages.at(-1);
    expect(last?.role).toBe("user");
    expect(JSON.stringify(last?.content)).toContain("Continue exactly where you stopped");
    expect(outcome.status).toBe("done");
    expect(outcome.finalAnswer).toBe("first half second half");
  });

  it("allows at most two continuations per answer", async () => {
    const { outcome, requests } = await run([
      { text: "a", stopReason: "max_tokens" },
      { text: "b", stopReason: "max_tokens" },
      { text: "c", stopReason: "max_tokens" },
      { text: "never requested" },
    ]);
    expect(requests).toHaveLength(3);
    expect(outcome.finalAnswer).toBe("abc");
  });

  it("never executes tool calls cut off by max_tokens", async () => {
    let executed = false;
    const tools = new ToolRegistry();
    tools.register({
      contract: defineToolContract({
        name: "write_thing",
        description: "writes",
        inputSchema: z.object({ text: z.string() }),
        outputSchema: z.object({}),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: async () => {
        executed = true;
        return { ok: true, data: {} };
      },
    });
    const { events, requests } = await run(
      [
        {
          toolCall: { id: "c1", name: "write_thing", args: { text: "partial" } },
          stopReason: "max_tokens",
        },
        { text: "split it" },
      ],
      {},
      tools,
    );
    expect(executed).toBe(false);
    const failed = events.find((e) => e.type === "tool.failed");
    expect(failed?.type === "tool.failed" && failed.data.code).toBe("TOOL_ARGS_TRUNCATED");
    expect(requests).toHaveLength(2);
  });

  it("treats a stream without an end event as an error, not done", async () => {
    const { outcome, events } = await run([{ noEnd: true, text: "partial" }]);
    expect(outcome.status).toBe("error");
    const raised = events.find((e) => e.type === "error.raised");
    expect(raised?.type === "error.raised" && raised.data.error.code).toBe(
      "PROVIDER_STREAM_TRUNCATED",
    );
  });
});
