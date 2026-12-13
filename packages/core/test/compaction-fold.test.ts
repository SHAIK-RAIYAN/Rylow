import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { validateToolPairIntegrity } from "@rylow/ai";
import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { selectT1Span } from "../src/context/compaction-t1.js";
import { fold, SUMMARY_PREFIX } from "../src/session/fold.js";
import { SessionStore } from "../src/session/store.js";

const SES = "ses_01HZZZZZZZZZZZZZZZZZZZZZZZ";

function ev<T extends RylowEvent["type"]>(
  type: T,
  data: Extract<RylowEvent, { type: T }>["data"],
): RylowEvent {
  return {
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session: SES,
    agent: "main",
    type,
    data,
  } as RylowEvent;
}

/** One turn: prompt, a tool call, its result, the final text. Returns events + ids. */
function turn(i: number) {
  const started = ev("turn.started", { turnId: `turn_${i}` });
  const user = ev("user.message", { text: `prompt ${i}` });
  const asst = ev("assistant.message", {
    content: [
      { type: "tool_call", id: `call_${i}`, name: "read_file", args: { path: `f${i}.ts` } },
    ],
  });
  const tool = ev("tool.completed", {
    callId: `call_${i}`,
    name: "read_file",
    content: `body ${i}`,
    ok: true,
  });
  const done = ev("assistant.message", { content: [{ type: "text", text: `answer ${i}` }] });
  const completed = ev("turn.completed", { turnId: `turn_${i}`, status: "success" });
  return { events: [started, user, asst, tool, done, completed], first: user.id, last: done.id };
}

function stream(n: number) {
  const turns = Array.from({ length: n }, (_, i) => turn(i + 1));
  const start = ev("session.started", { projectId: "p", cwd: "/w", model: "mock/m", mode: "ask" });
  return { turns, events: [start, ...turns.flatMap((t) => t.events)] };
}

function compaction(from: string, to: string, extra: Record<string, unknown> = {}): RylowEvent {
  return ev("context.compacted", {
    tier: "T1",
    beforeTokens: 1000,
    afterTokens: 100,
    spanFromEventId: from,
    spanToEventId: to,
    summaryMarkdown: "SUMMARY-ONE objective: ship",
    ...extra,
  });
}

describe("context.compacted shortens the model history (P10-T02)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cfold-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("replaces turns 1-7 with one summary and keeps turns 8-10 intact", () => {
    const { turns, events } = stream(10);
    const cmp = compaction(turns[0]?.first ?? "", turns[6]?.last ?? "");
    const state = fold([...events, cmp]);

    const first = state.messages[0];
    expect(first?.role).toBe("user");
    expect(first?.content[0]).toMatchObject({ type: "text" });
    expect(JSON.stringify(first)).toContain(SUMMARY_PREFIX.trim());
    expect(JSON.stringify(first)).toContain("SUMMARY-ONE");
    // summary + turns 8..10 (user, call, result, answer each) = 1 + 12
    expect(state.messages).toHaveLength(13);
    expect(JSON.stringify(state.messages)).not.toContain("prompt 3");
    expect(JSON.stringify(state.messages)).toContain("prompt 8");
    expect(validateToolPairIntegrity(state.messages).errors).toEqual([]);
    expect(state.compactions.at(-1)?.summaryText).toContain("SUMMARY-ONE");
    // The ledger records each compaction exactly once.
    expect(state.ledger.compactions).toHaveLength(1);
    expect(state.compactions).toHaveLength(1);
  });

  it("replays from events.jsonl to the same state", async () => {
    const { turns, events } = stream(10);
    const cmp = compaction(turns[0]?.first ?? "", turns[6]?.last ?? "");
    const store = await SessionStore.create({ projectRoot: dir, baseDir: dir, sessionId: SES });
    for (const e of [...events.slice(1), cmp]) await store.append(e);
    await store.fsync();
    const live = structuredClone(store.getState().messages);
    const id = store.getState().meta.projectId;
    await store.close();
    const reopened = await SessionStore.open({ baseDir: dir, projectId: id, sessionId: SES });
    expect(reopened.getState().messages).toEqual(live);
    expect(reopened.getState().messages).toHaveLength(13);
    await reopened.close();
  });

  it("a second compaction replaces the first summary plus newer turns", () => {
    const { turns, events } = stream(12);
    const c1 = compaction(turns[0]?.first ?? "", turns[5]?.last ?? "");
    const state1 = fold([
      ...events.slice(0, events.indexOf(turns[9]?.events[0] as RylowEvent)),
      c1,
    ]);
    expect(state1.messages[0]?.id).toBe(c1.id);
    const c2 = compaction(c1.id, turns[8]?.last ?? "", { summaryMarkdown: "SUMMARY-TWO" });
    const rest = events.slice(events.indexOf(turns[9]?.events[0] as RylowEvent));
    const state2 = fold([
      ...events.slice(0, events.indexOf(turns[9]?.events[0] as RylowEvent)),
      c1,
      ...rest,
      c2,
    ]);
    expect(state2.messages[0]?.id).toBe(c2.id);
    expect(JSON.stringify(state2.messages)).toContain("SUMMARY-TWO");
    expect(JSON.stringify(state2.messages)).not.toContain("SUMMARY-ONE");
    expect(validateToolPairIntegrity(state2.messages).errors).toEqual([]);
  });

  it("leaves history alone when the cut would split a tool pair", () => {
    const { turns, events } = stream(3);
    // Ends on the assistant tool_call of turn 2: its result lies outside the span.
    const call = turns[1]?.events[2] as RylowEvent;
    const state = fold([...events, compaction(turns[0]?.first ?? "", call.id)]);
    expect(state.messages).toHaveLength(12);
    expect(validateToolPairIntegrity(state.messages).errors).toEqual([]);
  });

  it("selectT1Span ends the span on a turn boundary and counts a prompt with its turn", () => {
    const { turns, events } = stream(6);
    const span = selectT1Span(events, { recentTurns: 2 });
    expect(span?.turns).toBe(4);
    expect(span?.to).toBe(turns[3]?.events.at(-1)?.id);
    expect(span?.from).toBe(events[0]?.id);
  });
});
