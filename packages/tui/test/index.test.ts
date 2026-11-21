import { describe, expect, it } from "vitest";
import { TUI_LAYER } from "../src/index.js";

describe("@rylow/tui stub", () => {
  it("exports TUI_LAYER", () => {
    expect(TUI_LAYER).toBe("tui");
  });
});
