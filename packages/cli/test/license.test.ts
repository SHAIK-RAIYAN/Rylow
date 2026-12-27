import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("LICENSE packaging (P01-T05)", () => {
  it("ships the AGPL-3.0 LICENSE in the published package identical to the root one", () => {
    const root = readFileSync(new URL("../../../LICENSE", import.meta.url), "utf8");
    const pkg = readFileSync(new URL("../LICENSE", import.meta.url), "utf8");
    expect(root).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
    expect(root).toContain("Version 3, 19 November 2007");
    expect(pkg.replace(/\r\n/g, "\n")).toBe(root.replace(/\r\n/g, "\n"));
  });
});
