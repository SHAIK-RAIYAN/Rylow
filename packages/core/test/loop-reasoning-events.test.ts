import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import type { RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/loop/agent-runner.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";

/** A model that thinks out loud before answering. */
class ThinkingClient implements ModelClient {
  async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
    yield { type: "start", model: req.model.id };
    yield { type: "reasoning.delta", text: "Check the " };
    yield { type: "reasoning.delta", text: "auth flow." };
    yield { type: "reasoning.done", block: { type: "reasoning", text: "Check the auth flow." } };
    yield { type: "text.delta", text: "All good." };
    yield { type: "usage", usage: { inputTokens: 10, outputTokens: 5 } };
    yield {
      type: "end",
      stopReason: "end_turn",
      message: { role: "assistant", content: [{ type: "text", text: "All good." }] },
    };
  }
}

describe("reasoning events reach the UI but not the session log (P12-T05)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-reason-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  it("forwards reasoning.delta and reasoning.message to onEvent, and never persists them", async () => {
    const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
    const seen: RylowEvent[] = [];
    const outcome = await runAgent(
      {
        prompt: "check",
        projectRoot: dir,
        session,
        model: "mock/model",
        onEvent: (e) => seen.push(e),
      },
      { modelClient: new ThinkingClient(), toolRegistry: new ToolRegistry() },
    );
    expect(outcome.status).toBe("done");

    const deltas = seen.filter((e) => e.type === "reasoning.delta");
    expect(deltas.map((e) => (e.type === "reasoning.delta" ? e.data.reasoningDelta : ""))).toEqual([
      "Check the ",
      "auth flow.",
    ]);
    const message = seen.find((e) => e.type === "reasoning.message");
    expect(message?.type === "reasoning.message" && message.data.text).toBe("Check the auth flow.");
    // Order: reasoning first, then the answer.
    expect(seen.findIndex((e) => e.type === "reasoning.message")).toBeLessThan(
      seen.findIndex((e) => e.type === "assistant.delta"),
    );

    // Not stored: reasoning text is live-only.
    expect(session.getEvents().some((e) => e.type.startsWith("reasoning."))).toBe(false);
    expect(outcome.events.some((e) => e.type.startsWith("reasoning."))).toBe(false);
    await session.close();
  });
});
