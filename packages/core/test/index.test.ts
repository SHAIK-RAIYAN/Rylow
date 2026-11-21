import { describe, expect, it } from "vitest";
import { CORE_LAYER } from "../src/index.js";

describe("@rylow/core stub", () => {
  it("exports CORE_LAYER", () => {
    expect(CORE_LAYER).toBe("core");
  });
});
