import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkPackageDependencies } from "../../../scripts/check-deps.mjs";

describe("Dependency-direction check", () => {
  it("passes on the actual packages directory", () => {
    const realPackagesDir = path.resolve(import.meta.dirname, "../../");
    const errors = checkPackageDependencies(realPackagesDir);
    expect(errors).toEqual([]);
  });

  it("detects forbidden dependency in package.json", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-deps-test-"));
    const protocolDir = path.join(tempDir, "protocol");
    fs.mkdirSync(protocolDir, { recursive: true });

    // protocol is forbidden from importing @rylow/core
    fs.writeFileSync(
      path.join(protocolDir, "package.json"),
      JSON.stringify({
        name: "@rylow/protocol",
        dependencies: {
          "@rylow/core": "*",
        },
      }),
    );

    const errors = checkPackageDependencies(tempDir);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toContain("violates layer ordering");

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("detects forbidden import statement in source files", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-deps-test-"));
    const tuiDir = path.join(tempDir, "tui");
    const srcDir = path.join(tuiDir, "src");
    fs.mkdirSync(srcDir, { recursive: true });

    fs.writeFileSync(
      path.join(tuiDir, "package.json"),
      JSON.stringify({
        name: "@rylow/tui",
        dependencies: {
          "@rylow/protocol": "*",
        },
      }),
    );

    // tui is strictly forbidden from importing @rylow/core
    fs.writeFileSync(path.join(srcDir, "bad.ts"), 'import { something } from "@rylow/core";');

    const errors = checkPackageDependencies(tempDir);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toContain("imports '@rylow/core', which violates layer ordering");

    fs.rmSync(tempDir, { recursive: true, force: true });
  });
});
