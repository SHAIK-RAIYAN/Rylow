import type { NormalizedRequest, StreamEvent } from "@rylow/ai";
import { describe, expect, it } from "vitest";
import { createScriptedModelClient, FakeClock } from "../src/index.js";

const req = {
  model: { id: "mock/x", provider: "mock" },
  system: [],
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
  tools: [],
} as unknown as NormalizedRequest;

async function drain(it: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe("mock client audit fixes", () => {
  it("a fault does not use up a scripted answer: the retry gets it", async () => {
    const client = createScriptedModelClient({
      faults: [{ atTurn: 1, kind: "http500" }],
      turns: [{ respond: { text: "first" } }, { respond: { text: "second" } }],
    });
    await expect(drain(client.stream(req))).rejects.toThrow();
    const retry = await drain(client.stream(req));
    expect(JSON.stringify(retry)).toContain("first");
    const next = await drain(client.stream(req));
    expect(JSON.stringify(next)).toContain("second");
  });

  it("a fault with only error.status maps to that failure, and an unknown one throws loudly", async () => {
    const client = createScriptedModelClient({ faults: [{ atTurn: 1, error: { status: 429 } }] });
    await expect(drain(client.stream(req))).rejects.toMatchObject({ code: "PROVIDER_RETRYABLE" });
    const odd = createScriptedModelClient({ faults: [{ atTurn: 1, error: { message: "x" } }] });
    await expect(drain(odd.stream(req))).rejects.toThrow(/no kind/);
  });

  it("an invalid scripted tool call carries no parsed args", async () => {
    const client = createScriptedModelClient({
      turns: [
        { respond: { toolCalls: [{ name: "t", args: { a: 1 }, valid: false, rawJson: "{a" }] } },
      ],
    });
    const events = await drain(client.stream(req));
    const end = events.find((e) => e.type === "tool_call.end");
    expect(end).toMatchObject({ valid: false, args: null });
  });
});

describe("FakeClock.install", () => {
  it("also drives new Date() and performance.now, and uninstall restores them", () => {
    const clock = new FakeClock(1_700_000_000_000);
    const realNow = Date.now;
    clock.install();
    try {
      // biome-ignore lint/complexity/useDateNow: the test checks that new Date() follows the clock
      expect(Number(new Date())).toBe(1_700_000_000_000);
      expect(new Date(5).getTime()).toBe(5);
      const p0 = performance.now();
      clock.advance(250);
      expect(performance.now() - p0).toBe(250);
      expect(Date.now()).toBe(1_700_000_000_250);
    } finally {
      clock.uninstall();
    }
    expect(Date.now).toBe(realNow);
    // biome-ignore lint/complexity/useDateNow: the test checks that new Date() is real again
    expect(Math.abs(Number(new Date()) - Date.now())).toBeLessThan(1000);
  });
});
