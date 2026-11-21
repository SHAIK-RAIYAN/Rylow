import { describe, expect, it } from "vitest";
import { SANDBOX_LAYER } from "../src/index.js";

describe("@rylow/sandbox stub", () => {
  it("exports SANDBOX_LAYER", () => {
    expect(SANDBOX_LAYER).toBe("sandbox");
  });
});
