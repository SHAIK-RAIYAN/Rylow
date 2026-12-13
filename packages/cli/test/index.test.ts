import { describe, expect, it } from "vitest";
import { CLI_NAME, CLI_VERSION } from "../src/index.js";

describe("@rylow-ai/cli stub", () => {
  it("exports CLI_NAME and CLI_VERSION", () => {
    expect(CLI_NAME).toBe("rylow");
    expect(CLI_VERSION).toBe("0.1.0-alpha.2");
  });
});
