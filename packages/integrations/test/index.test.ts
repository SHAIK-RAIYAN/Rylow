import { describe, expect, it } from "vitest";
import { INTEGRATIONS_LAYER } from "../src/index.js";

describe("@rylow/integrations stub", () => {
  it("exports INTEGRATIONS_LAYER", () => {
    expect(INTEGRATIONS_LAYER).toBe("integrations");
  });
});
