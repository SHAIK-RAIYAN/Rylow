import { describe, expect, it } from "vitest";
import { runPerfBenchmark } from "../src/suites/perf/runner.js";

describe("Performance Budgets Audit (M6-T03)", () => {
  it("executes the full performance benchmark suite within budget thresholds", async () => {
    const res = await runPerfBenchmark();

    expect(res.suite).toBe("perf");
    expect(res.platform).toBe(process.platform);
    expect(res.passed).toBe(true);
    expect(res.summary).toContain("passed within targets");

    // P16: Token estimation
    expect(res.metrics.P16).toBeDefined();
    expect(res.metrics.P16.measured).toBeLessThanOrEqual(res.metrics.P16.hardFail);

    // P15: Context packet assembly
    expect(res.metrics.P15).toBeDefined();
    expect(res.metrics.P15.measured).toBeLessThanOrEqual(res.metrics.P15.hardFail);

    // P18: Tool dispatch overhead
    expect(res.metrics.P18).toBeDefined();
    expect(res.metrics.P18.measured).toBeLessThanOrEqual(res.metrics.P18.hardFail);

    // P5: Streaming frame time
    expect(res.metrics.P5).toBeDefined();
    expect(res.metrics.P5.measured).toBeLessThanOrEqual(res.metrics.P5.hardFail);

    // P6: Bytes per streamed token
    expect(res.metrics.P6).toBeDefined();
    expect(res.metrics.P6.measured).toBeLessThanOrEqual(res.metrics.P6.hardFail);

    // P9: Heap growth slope
    expect(res.metrics.P9).toBeDefined();
    expect(res.metrics.P9.measured).toBeLessThanOrEqual(res.metrics.P9.hardFail);
  });
});
