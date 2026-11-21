import { describe, expect, it } from "vitest";
import { runSpikeS1Benchmark } from "../src/suites/tui-s1/index.js";

describe("Spike S1: TUI Renderer Benchmark (M0-T12)", () => {
  it("runs Spike S1 comparison benchmark and determines candidate A as winner", async () => {
    const result = await runSpikeS1Benchmark();

    expect(result.winner).toBe("candidateA");
    expect(result.candidateA.timeToFirstFrameMs).toBeLessThanOrEqual(300);
    expect(result.candidateA.p95FrameTimeMs).toBeLessThanOrEqual(16);
    expect(result.candidateA.bytesWrittenPerToken).toBeLessThanOrEqual(200);
    expect(result.candidateA.scrollbackPreserved).toBe(true);
    expect(result.summary).toContain("Candidate A (PiTuiRenderer)");
  });
});
