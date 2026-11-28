import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { PROTOCOL_VERSION, RYLOW_VERSION, rylowUserAgent } from "../src/index.js";

const require = createRequire(import.meta.url);
const cliPkg = require("../../cli/package.json") as { version: string };

describe("@rylow/protocol stub", () => {
  it("exports PROTOCOL_VERSION", () => {
    expect(PROTOCOL_VERSION).toBe("1.0.0");
  });

  it("matches RYLOW_VERSION to packages/cli/package.json version (P01-T03)", () => {
    expect(RYLOW_VERSION).toBe(cliPkg.version);
    expect(rylowUserAgent()).toContain(`rylow/${cliPkg.version}`);
  });
});
