import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { describe, expect, it } from "vitest";
import {
  createRecordingModelClient,
  createReplayModelClient,
  loadTrace,
  parseTrace,
  serializeTrace,
} from "../src/index.js";

const ROOT = path.join(os.tmpdir(), "rylow-trace-root");

function request(prompt: string, resultsOk: boolean[] = [], tools = ["read_file"]) {
  return {
    model: { id: "mock/x", provider: "mock" },
    system: [],
    messages: [
      { role: "user", content: [{ type: "text", text: prompt }] },
      ...resultsOk.map((ok, i) => ({
        role: "user",
        content: [
          { type: "tool_result", toolCallId: `c${i}`, name: "read_file", content: "x", ok },
        ],
      })),
    ],
    tools: tools.map((name) => ({ name })),
  } as unknown as NormalizedRequest;
}

const SECRET = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";

function inner(events: StreamEvent[]): ModelClient {
  return {
    async *stream() {
      for (const e of events) yield e;
    },
  };
}

const turnEvents: StreamEvent[] = [
  { type: "start", model: "mock/x" },
  { type: "text.delta", text: `look at ${path.join(ROOT, "a.js")} key ${SECRET}` },
  { type: "tool_call.start", index: 0, id: "c1", name: "read_file" },
  {
    type: "tool_call.end",
    index: 0,
    args: { path: "a.js" },
    argsRaw: '{"path":"a.js"}',
    valid: true,
  },
  { type: "usage", usage: { inputTokens: 10, outputTokens: 2 } },
  {
    type: "end",
    stopReason: "tool_use",
    message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
  },
];

async function drain(it: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe("golden trace recorder and replay", () => {
  it("redacts secrets and the root from a recorded stream error", async () => {
    const failing: ModelClient = {
      // biome-ignore lint/correctness/useYield: throws before yielding on purpose
      async *stream() {
        throw new Error(`401 for key ${SECRET} in ${path.join(ROOT, "a.js")}`);
      },
    };
    const rec = createRecordingModelClient(failing, { roots: [ROOT] });
    await expect(drain(rec.stream(request("go")))).rejects.toThrow();
    const message = rec.trace().turns[0]?.error?.message ?? "";
    expect(message).not.toContain(SECRET);
    expect(message).not.toContain(ROOT);
    expect(message).toContain("<ROOT>");
  });

  it("records a redacted copy, passes events through, and writes JSONL", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-trace-"));
    try {
      const file = path.join(dir, "t.trace.jsonl");
      const rec = createRecordingModelClient(inner(turnEvents), { path: file, roots: [ROOT] });
      const seen = await drain(rec.stream(request("fix it")));
      expect(seen).toEqual(turnEvents);
      const raw = fs.readFileSync(file, "utf-8");
      expect(raw).not.toContain(SECRET);
      expect(raw).not.toContain(ROOT);
      expect(raw).toContain("<ROOT>");
      const trace = loadTrace(file);
      expect(trace.turns).toHaveLength(1);
      expect(trace.turns[0]?.key.calls).toEqual(["read_file"]);
      expect(parseTrace(serializeTrace(trace))).toEqual(trace);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("replays recorded events with the new root and fails on drift or extra turns", async () => {
    const rec = createRecordingModelClient(inner(turnEvents), { roots: [ROOT] });
    await drain(rec.stream(request("fix it")));
    const other = path.join(os.tmpdir(), "rylow-other-root");
    const replay = createReplayModelClient(rec.trace(), { root: other });

    const events = await drain(replay.stream(request("fix it")));
    const text = events.find((e) => e.type === "text.delta");
    expect(text && "text" in text ? text.text : "").toContain(path.join(other, "a.js"));
    expect(replay.turns()).toBe(1);

    // Turn 2 does not exist in the trace.
    await expect(drain(replay.stream(request("fix it", [true])))).rejects.toThrow(/turn 2/);
    expect(replay.drift()).toHaveLength(1);
  });

  it("names what changed: prompt, tool result shape, or a tool that is gone", async () => {
    const rec = createRecordingModelClient(inner(turnEvents), { roots: [ROOT] });
    await drain(rec.stream(request("fix it")));

    const changedPrompt = createReplayModelClient(rec.trace(), { root: ROOT });
    await expect(drain(changedPrompt.stream(request("do something else")))).rejects.toThrow(
      /task prompt changed/,
    );
    const failedResult = createReplayModelClient(rec.trace(), { root: ROOT });
    await expect(drain(failedResult.stream(request("fix it", [false])))).rejects.toThrow(
      /tool results differ/,
    );
    const noTool = createReplayModelClient(rec.trace(), { root: ROOT });
    await expect(drain(noTool.stream(request("fix it", [], ["grep"])))).rejects.toThrow(
      /tools no longer offered: read_file/,
    );
  });

  it("accepts different tool output text unless strict", async () => {
    const rec = createRecordingModelClient(inner(turnEvents), { roots: [ROOT] });
    await drain(rec.stream(request("fix it")));
    await drain(rec.stream(request("fix it", [true])));
    const changed = request("fix it", [true]);
    (changed.messages[1]?.content[0] as { content: string }).content = "other output 12ms";

    const lenient = createReplayModelClient(rec.trace(), { root: ROOT });
    await drain(lenient.stream(request("fix it")));
    await expect(drain(lenient.stream(changed))).resolves.toBeDefined();

    const strict = createReplayModelClient(rec.trace(), { root: ROOT, strict: true });
    await drain(strict.stream(request("fix it")));
    await expect(drain(strict.stream(changed))).rejects.toThrow(/message history changed/);
  });

  it("records a stream that throws and replays the same failure", async () => {
    const failing: ModelClient = {
      // biome-ignore lint/correctness/useYield: a stream that fails before any event
      async *stream() {
        throw new Error("boom");
      },
    };
    const rec = createRecordingModelClient(failing, { roots: [ROOT] });
    await expect(drain(rec.stream(request("fix it")))).rejects.toThrow("boom");
    const replay = createReplayModelClient(rec.trace(), { root: ROOT });
    await expect(drain(replay.stream(request("fix it")))).rejects.toThrow("boom");
  });
});
