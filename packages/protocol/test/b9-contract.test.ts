import { describe, expect, it } from "vitest";
import { parseEventLenient } from "../src/events.js";
import { summaryRefSchema } from "../src/summary.js";

describe("summary refs", () => {
  it("accepts Windows absolute paths and path:line:col", () => {
    for (const ref of ["src/a.ts:12", "C:\\work\\a.ts:12", "src/a.ts:12:5", "src/a.ts:3-9"]) {
      expect(summaryRefSchema.safeParse(ref).success).toBe(true);
    }
    expect(summaryRefSchema.safeParse("no line here").success).toBe(false);
  });
});

describe("parseEventLenient", () => {
  const base = {
    id: "evt_01HZZZZZZZZZZZZZZZZZZZZZZZ",
    ts: new Date().toISOString(),
    session: "ses_01HZZZZZZZZZZZZZZZZZZZZZZZ",
    agent: "main",
  };
  it("names a newer version and an unknown type instead of calling them corrupt", () => {
    expect(parseEventLenient({ ...base, v: 2, type: "session.started", data: {} })).toMatchObject({
      ok: false,
      reason: "newer_version",
    });
    expect(parseEventLenient({ ...base, v: 1, type: "future.thing", data: {} })).toMatchObject({
      ok: false,
      reason: "unknown_type",
      type: "future.thing",
    });
    expect(parseEventLenient("{not json")).toMatchObject({ ok: false, reason: "invalid_json" });
    expect(parseEventLenient({ ...base, v: 1, type: "assistant.delta", data: {} })).toMatchObject({
      ok: false,
      reason: "invalid",
    });
  });
  it("parses a valid event", () => {
    const r = parseEventLenient({
      ...base,
      v: 1,
      type: "assistant.delta",
      data: { textDelta: "hi" },
    });
    expect(r.ok).toBe(true);
  });
});
