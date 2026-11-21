import { describe, expect, it } from "vitest";
import { BENCH_LAYER } from "../src/index.js";

describe("@rylow/bench stub", () => {
  it("exports BENCH_LAYER", () => {
    expect(BENCH_LAYER).toBe("bench");
  });
});
