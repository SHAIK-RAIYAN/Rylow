import { describe, expect, it } from "vitest";
import { TOOLS_LAYER } from "../src/index.js";

describe("@rylow/tools stub", () => {
  it("exports TOOLS_LAYER", () => {
    expect(TOOLS_LAYER).toBe("tools");
  });
});
