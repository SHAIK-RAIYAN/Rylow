import { describe, expect, it } from "vitest";
import {
  executeRecall,
  recallContract,
  recallInputSchema,
  recallOutputSchema,
} from "../src/search/recall.js";

describe("Recall Tool (M2-T06)", () => {
  it("conforms to canonical tool contract (R0, concurrencySafe)", () => {
    expect(recallContract.name).toBe("recall");
    expect(recallContract.risk).toBe("R0");
    expect(recallContract.concurrencySafe).toBe(true);
    expect(recallContract.description).toContain("SQLite FTS5 index");
  });

  it("validates inputs and outputs with Zod schemas", () => {
    const valid = recallInputSchema.parse({
      query: "database connection pool leak",
      kinds: ["tool", "decision"],
      limit: 5,
    });
    expect(valid.limit).toBe(5);
    expect(valid.kinds).toEqual(["tool", "decision"]);

    const validOutput = recallOutputSchema.parse({
      hits: [
        {
          event: "evt_01JDJ5K6M7N8P9Q0R1S2T3U4V1",
          turn: 2,
          kind: "tool",
          snippet: "Connection pool exhausted at **localhost:5432**",
          score: 1.25,
        },
      ],
      note: "Top result found",
    });
    expect(validOutput.hits.length).toBe(1);
  });

  it("executes recall search through searchRecall context hook", async () => {
    const mockCtx = {
      searchRecall: async (opts: { query: string; limit?: number }) => ({
        hits: [
          {
            event: "evt_123",
            turn: 1,
            kind: "user",
            snippet: `Found matching query: **${opts.query}**`,
            score: 2.5,
          },
        ],
        note: `Searched for ${opts.query} with limit ${opts.limit ?? 10}`,
      }),
    };

    const res = await executeRecall({ query: "postgres metrics" }, mockCtx);
    expect(res.ok).toBe(true);
    expect(res.data?.hits.length).toBe(1);
    expect(res.data?.hits[0]?.snippet).toContain("**postgres metrics**");
    expect(res.data?.note).toContain("Searched for postgres metrics");
  });

  it("handles missing search context gracefully without throwing", async () => {
    const res = await executeRecall({ query: "orphan query" });
    expect(res.ok).toBe(true);
    expect(res.data?.hits).toEqual([]);
    expect(res.data?.note).toContain("No FTS index attached");
  });
});
