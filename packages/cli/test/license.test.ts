import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("LICENSE packaging (P01-T05)", () => {
  it("ships an Apache-2.0 LICENSE in the published package identical to the root one", () => {
    const root = readFileSync(new URL("../../../LICENSE", import.meta.url), "utf8");
    const pkg = readFileSync(new URL("../LICENSE", import.meta.url), "utf8");
    expect(root).toContain("Apache License");
    expect(root).toContain("Version 2.0, January 2004");
    expect(root).toContain("Copyright 2026 Shaik Raiyan");
    expect(pkg.replace(/\r\n/g, "\n")).toBe(root.replace(/\r\n/g, "\n"));
  });
});
