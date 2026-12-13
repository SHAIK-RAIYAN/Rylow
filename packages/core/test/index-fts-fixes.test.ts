import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import {
  createHighlightSnippet,
  indexKindFor,
  SqliteSessionIndex,
} from "../src/session/index-sqlite.js";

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

describe("session FTS fixes (P10-T05)", () => {
  it("finds non-English text (German and Hindi)", () => {
    const index = new SqliteSessionIndex(":memory:");
    index.rebuildFromEvents(
      [
        ev("user.message", { text: "Bitte prüfe die Größenänderung der Übersicht" }),
        ev("user.message", { text: "कृपया डेटाबेस माइग्रेशन की जाँच करें" }),
      ],
      SES,
    );
    expect(index.searchRecall({ query: "Größenänderung" }).hits.length).toBe(1);
    expect(index.searchRecall({ query: "डेटाबेस" }).hits.length).toBe(1);
    // Diacritics fold: plain "prufe" still matches "prüfe".
    expect(index.searchRecall({ query: "prufe" }).hits.length).toBe(1);
    expect(createHighlightSnippet("Die Größenänderung ist da", "Größenänderung")).toContain(
      "**Größenänderung**",
    );
    index.close();
  });

  it("maps event kinds: assistant.message is assistant, turn.completed is event", () => {
    expect(indexKindFor("assistant.message")).toBe("assistant");
    expect(indexKindFor("turn.completed")).toBe("event");
    expect(indexKindFor("user.message")).toBe("user");
    expect(indexKindFor("tool.completed")).toBe("tool");
    expect(indexKindFor("context.compacted")).toBe("summary");
  });

  it("derives turn numbers from turn order and marks tool rows untrusted", () => {
    const index = new SqliteSessionIndex(":memory:");
    const u1 = ev("user.message", { text: "first alpha" });
    const t2 = ev("tool.completed", {
      callId: "c",
      name: "read_file",
      content: "second beta",
      ok: true,
    });
    index.rebuildFromEvents(
      [
        u1,
        ev("turn.started", { turnId: "turn_1" }),
        ev("assistant.message", { content: [{ type: "text", text: "turn one gamma" }] }),
        ev("turn.started", { turnId: "turn_2" }),
        t2,
        ev("turn.started", { turnId: "turn_3" }),
        ev("assistant.message", { content: [{ type: "text", text: "turn three delta" }] }),
      ],
      SES,
    );
    const gamma = index.searchRecall({ query: "gamma" }).hits[0];
    const delta = index.searchRecall({ query: "delta" }).hits[0];
    const beta = index.searchRecall({ query: "beta" }).hits[0];
    expect(gamma?.turn).toBe(1);
    expect(beta?.turn).toBe(2);
    expect(delta?.turn).toBe(3);
    expect(gamma?.kind).toBe("assistant");
    expect(beta?.trust).toBe("untrusted");
    expect(index.searchRecall({ query: "alpha" }).hits[0]?.trust).toBe("trusted");
    index.close();
  });

  it("rebuilding a session replaces its rows without corrupting search", () => {
    const index = new SqliteSessionIndex(":memory:");
    const first = [ev("user.message", { text: "persimmon harvest notes" })];
    index.rebuildFromEvents(first, SES);
    index.rebuildFromEvents([ev("user.message", { text: "kumquat harvest notes" })], SES);
    expect(index.searchRecall({ query: "persimmon" }).hits.length).toBe(0);
    expect(index.searchRecall({ query: "kumquat" }).hits.length).toBe(1);
    expect(index.searchRecall({ query: "harvest" }).hits.length).toBe(1);
    index.rebuildFromEvents([], undefined);
    expect(index.searchRecall({ query: "kumquat" }).hits.length).toBe(0);
    index.close();
  });
});
