import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RYLOW_VERSION, rylowUserAgent } from "../src/index.js";

describe("RYLOW_VERSION (P01-T03)", () => {
  it("equals packages/cli/package.json version", () => {
    const pkg = JSON.parse(
      readFileSync(new URL("../../cli/package.json", import.meta.url), "utf8"),
    ) as { version: string };
    expect(RYLOW_VERSION).toBe(pkg.version);
  });

  it("user agent carries the real version and repo URL", () => {
    const ua = rylowUserAgent();
    expect(ua.startsWith(`rylow/${RYLOW_VERSION} (+https://github.com/SHAIK-RAIYAN/Rylow;`)).toBe(
      true,
    );
  });
});
