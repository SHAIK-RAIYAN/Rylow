import { describe, expect, it } from "vitest";
import { TESTKIT_LAYER } from "../src/index.js";

describe("@rylow/testkit stub", () => {
  it("exports TESTKIT_LAYER", () => {
    expect(TESTKIT_LAYER).toBe("testkit");
  });
});
