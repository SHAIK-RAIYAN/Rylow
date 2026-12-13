import type { ModelClient, ModelInfo, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { createEmptyTaskLedger, generateEventId, type RylowEvent } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { executeCompactionT1 } from "../src/context/compaction-t1.js";
import { createModelSummarizer, SummarizerTransportError } from "../src/context/summarizer.js";

const MODEL: ModelInfo = {
  id: "mock/summ",
  ref: "mock/summ",
  name: "summ",
  provider: "mock",
  family: "openai-chat",
  contextWindow: 32000,
  maxOutput: 4000,
  caps: { tools: true, parallelTools: true, reasoning: false },
};

class TextClient implements ModelClient {
  readonly requests: NormalizedRequest[] = [];
  constructor(private readonly answers: Array<string | Error>) {}
  async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
    this.requests.push(req);
    const answer = this.answers[Math.min(this.requests.length - 1, this.answers.length - 1)];
    if (answer instanceof Error) throw answer;
    yield { type: "text.delta", text: answer ?? "" };
  }
}

function ev<T extends RylowEvent["type"]>(
  type: T,
  data: Extract<RylowEvent, { type: T }>["data"],
): RylowEvent {
  return {
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session: "ses_01HZZZZZZZZZZZZZZZZZZZZZZZ",
    agent: "main",
    type,
    data,
  } as RylowEvent;
}

function turns(n: number, secret?: string): RylowEvent[] {
  const events: RylowEvent[] = [];
  for (let i = 1; i <= n; i++) {
    events.push(ev("turn.started", { turnId: `turn_${i}` }));
    events.push(ev("user.message", { text: `step ${i} ${secret ?? ""}` }));
    events.push(ev("assistant.message", { content: [{ type: "text", text: `did step ${i}` }] }));
    events.push(ev("turn.completed", { turnId: `turn_${i}`, status: "success" }));
  }
  return events;
}

function ledger() {
  const l = createEmptyTaskLedger();
  l.objective = "Ship the widget";
  l.filesChanged.push({ path: "src/widget.ts", ops: ["edit"], lastEvent: "x", checkpoint: "cp_0" });
  return l;
}

const VALID = JSON.stringify({
  objective: "Ship the widget",
  currentState: "Widget partly done",
  completed: [{ text: "step 1 done" }],
  filesAndSymbols: [{ path: "src/widget.ts", symbols: [], change: "edited" }],
  nextActions: ["finish widget"],
});

describe("createModelSummarizer (P10-T01)", () => {
  it("accepts a valid model summary without fallback", async () => {
    const client = new TextClient([`\`\`\`json\n${VALID}\n\`\`\``]);
    const result = await executeCompactionT1({
      events: turns(5),
      ledger: ledger(),
      summarizer: createModelSummarizer(client, MODEL),
      config: { recentTurns: 1 },
    });
    expect(result?.fallbackUsed).toBe(false);
    expect(result?.summary.objective).toBe("Ship the widget");
    expect(result?.summary.model).toBe("mock/summ");
    const req = client.requests[0];
    expect(req?.toolChoice).toBe("none");
    expect(req?.tools).toEqual([]);
    expect(req?.maxOutputTokens).toBe(4000);
  });

  it("falls back to the ledger summary after two garbage answers", async () => {
    const client = new TextClient(["not json at all"]);
    const result = await executeCompactionT1({
      events: turns(5),
      ledger: ledger(),
      summarizer: createModelSummarizer(client, MODEL),
      config: { recentTurns: 1 },
    });
    expect(client.requests).toHaveLength(2);
    expect(result?.fallbackUsed).toBe(true);
    expect(result?.summary.objective).toBe("Ship the widget");
    expect(result?.summary.filesAndSymbols.map((f) => f.path)).toContain("src/widget.ts");
  });

  it("fails loudly when the model call itself fails", async () => {
    const client = new TextClient([new Error("connection reset")]);
    await expect(
      executeCompactionT1({
        events: turns(5),
        ledger: ledger(),
        summarizer: createModelSummarizer(client, MODEL),
        config: { recentTurns: 1 },
      }),
    ).rejects.toBeInstanceOf(SummarizerTransportError);
  });

  it("redacts secrets from the transcript sent to the model", async () => {
    const secret = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEF";
    const client = new TextClient([VALID]);
    await executeCompactionT1({
      events: turns(5, secret),
      ledger: ledger(),
      summarizer: createModelSummarizer(client, MODEL),
      config: { recentTurns: 1 },
    });
    const sent = JSON.stringify(client.requests[0]?.messages);
    expect(sent).toContain("step 1");
    expect(sent).not.toContain(secret);
  });
});
