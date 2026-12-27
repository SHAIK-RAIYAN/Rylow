import { describe, expect, it } from "vitest";
import { isPerfDebugEnabled, PerfTrace } from "../src/perf.js";

describe("PerfTrace diagnostics", () => {
  it("detects RYLOW_DEBUG_PERF=1 opt-in flag", () => {
    expect(isPerfDebugEnabled({})).toBe(false);
    expect(isPerfDebugEnabled({ RYLOW_DEBUG_PERF: "0" })).toBe(false);
    expect(isPerfDebugEnabled({ RYLOW_DEBUG_PERF: "1" })).toBe(true);
  });

  it("is a no-op with zero stages when disabled", async () => {
    const trace = new PerfTrace(false);
    const stop = trace.startTimer("startup");
    const val = await trace.measure("work", async () => 42);
    stop();
    trace.mark("done");
    trace.setCounter("inputTokens", 123);
    trace.setMeta("provider", "google");

    expect(val).toBe(42);
    const s = trace.summary();
    expect(s.stages).toEqual([]);
    expect(s.marks).toEqual({});
    expect(s.counters).toEqual({});
    expect(s.meta).toEqual({});
  });

  it("records monotonic durations, slowest stages, and sanitizes sensitive keys", async () => {
    const trace = new PerfTrace(true);
    trace.setMeta("provider", "google");
    trace.setMeta("model", "google/gemini-2.5-flash");
    trace.setMeta("apiKey", "sk-SECRET-DO-NOT-LOG");
    trace.setMeta("userPrompt", "secret user text");
    trace.setMeta("authorizationHeader", "Bearer xyz");
    trace.setCounter("toolTokens", 1200);
    trace.setCounter("retryCount", 1);

    trace.recordDuration("fast_step", 2.5);
    await trace.measure("slow_step", async () => {
      await new Promise((r) => setTimeout(r, 12));
    });
    trace.mark("first_token");

    const s = trace.summary();
    expect(s.stages).toHaveLength(2);
    expect(s.slowestStages[0]?.name).toBe("slow_step");
    expect(s.slowestStages[0]?.durationMs).toBeGreaterThanOrEqual(5);
    expect(s.meta.provider).toBe("google");
    expect(s.meta.model).toBe("google/gemini-2.5-flash");
    expect(s.meta.apiKey).toBeUndefined();
    expect(s.meta.userPrompt).toBeUndefined();
    expect(s.meta.authorizationHeader).toBeUndefined();

    const report = trace.formatReport("turn");
    expect(report).toContain("[perf:turn]");
    expect(report).toContain("slowest: slow_step:");
    expect(report).not.toContain("sk-SECRET");
    expect(report).not.toContain("secret user text");
    expect(report).not.toContain("Bearer xyz");
  });
});
