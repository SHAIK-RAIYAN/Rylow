import { describe, expect, it } from "vitest";
import { askUserContract, askUserInputSchema, executeAskUser } from "../src/index.js";

const input = (over: Record<string, unknown> = {}) =>
  askUserInputSchema.parse({
    question: "Which database?",
    options: [{ label: "Postgres", description: "Relational" }, { label: "SQLite" }],
    ...over,
  });

describe("ask_user contract (UX2-I09)", () => {
  it("is a read-only (R0) tool named ask_user", () => {
    expect(askUserContract.name).toBe("ask_user");
    expect(askUserContract.risk).toBe("R0");
  });

  it("takes 2 to 4 options and allowOther defaults to true", () => {
    const ok = input();
    expect(ok.allowOther).toBe(true);
    expect(ok.multiSelect).toBeUndefined();
    expect(() => input({ options: [{ label: "only one" }] })).toThrow();
    const five = Array.from({ length: 5 }, (_, i) => ({ label: `o${i}` }));
    expect(() => input({ options: five })).toThrow();
    expect(() => input({ question: "" })).toThrow();
    expect(input({ allowOther: false }).allowOther).toBe(false);
    expect(input({ multiSelect: true }).multiSelect).toBe(true);
  });

  it("returns the answers the person gave", async () => {
    const res = await executeAskUser(input(), { ask: async () => ({ answers: ["SQLite"] }) });
    expect(res).toEqual({ ok: true, data: { status: "answered", answers: ["SQLite"] } });
  });

  it("returns 'skipped' when the person skips, and when nobody can answer", async () => {
    const skipped = await executeAskUser(input(), { ask: async () => null });
    expect(skipped.ok).toBe(true);
    expect(skipped.data?.status).toBe("skipped");
    expect(skipped.data?.answers).toEqual([]);
    const headless = await executeAskUser(input(), {});
    expect(headless.data?.status).toBe("skipped");
    expect(headless.data?.note).toContain("best default");
  });

  it("passes the question and the abort signal to the UI", async () => {
    const ac = new AbortController();
    let seen: unknown;
    let sig: AbortSignal | undefined;
    await executeAskUser(input({ multiSelect: true }), {
      ask: async (i, s) => {
        seen = i;
        sig = s;
        return { answers: ["a", "b"] };
      },
      signal: ac.signal,
    });
    expect((seen as { multiSelect: boolean }).multiSelect).toBe(true);
    expect(sig).toBe(ac.signal);
  });
});
