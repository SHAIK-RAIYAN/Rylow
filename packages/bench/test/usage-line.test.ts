import { describe, expect, it } from "vitest";
import { formatTurnUsageLine, turnUsage, turnUsageFromEvents } from "../src/index.js";

describe("per-turn usage line data", () => {
  it("formats tokens, cached share, cost and time", () => {
    const u = turnUsage({
      inputTokens: 400,
      outputTokens: 340,
      cacheReadTokens: 800,
      costUsd: 0.004,
      wallMs: 3200,
    });
    expect(u.promptTokens).toBe(1200);
    expect(u.cachedPercent).toBe(67);
    expect(formatTurnUsageLine(u)).toBe("1.2k in · 340 out · 67% cached · $0.0040 · 3.2s");
  });

  it("says free for free and local models and omits an unknown cost", () => {
    expect(formatTurnUsageLine(turnUsage({ inputTokens: 90, outputTokens: 10, free: true }))).toBe(
      "90 in · 10 out · free",
    );
    expect(formatTurnUsageLine(turnUsage({ inputTokens: 90, outputTokens: 10 }))).toBe(
      "90 in · 10 out",
    );
  });

  it("totals usage.recorded events and takes wall time from timestamps", () => {
    const events = [
      { type: "turn.started", ts: "2026-01-01T00:00:00.000Z" },
      {
        type: "usage.recorded",
        ts: "2026-01-01T00:00:01.000Z",
        data: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 300, costUsd: 0.01 },
      },
      {
        type: "usage.recorded",
        ts: "2026-01-01T00:00:02.500Z",
        data: { inputTokens: 50, outputTokens: 10, costUsd: 0.005 },
      },
    ];
    const u = turnUsageFromEvents(events);
    expect(u).toMatchObject({ inputTokens: 150, outputTokens: 30, wallMs: 2500, costUsd: 0.015 });
    expect(u.cachedPercent).toBe(67);
    // One request without a price makes the whole cost unknown.
    const unknown = turnUsageFromEvents([
      ...events,
      { type: "usage.recorded", data: { inputTokens: 1, outputTokens: 1 } },
    ]);
    expect(unknown.costUsd).toBeNull();
  });
});
