import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CLI_NAME, CLI_VERSION } from "../src/index.js";

const cliPkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
};

describe("@rylow-ai/cli stub", () => {
  it("exports CLI_NAME and CLI_VERSION", () => {
    expect(CLI_NAME).toBe("rylow");
    expect(CLI_VERSION).toBe(cliPkg.version);
  });
});
