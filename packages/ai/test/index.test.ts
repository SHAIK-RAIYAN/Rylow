import { describe, expect, it } from "vitest";
import { AI_LAYER } from "../src/index.js";

describe("@rylow/ai stub", () => {
  it("exports AI_LAYER", () => {
    expect(AI_LAYER).toBe("ai");
  });
});
