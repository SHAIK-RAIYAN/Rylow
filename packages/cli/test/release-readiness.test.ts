import * as fs from "node:fs/promises";
import * as path from "node:path";
import { runPerfBenchmark } from "@rylow/bench";
import { settingsSchema } from "@rylow/protocol";
import {
  THREAT_MODEL_REGISTRY,
  verifyThreatModelCoverage,
  WINDOWS_SANDBOX_EVALUATION,
} from "@rylow/sandbox";
import { TERMINAL_COMPATIBILITY_MATRIX } from "@rylow/tui";
import { describe, expect, it } from "vitest";

describe("1.0 Release Readiness & Verification Checklist (M6-T08)", () => {
  it("verifies @rylow-ai/cli package.json publication manifest", async () => {
    const pkgPath = path.resolve(process.cwd(), "packages/cli/package.json");
    const raw = await fs.readFile(pkgPath, "utf-8");
    const pkg = JSON.parse(raw);

    expect(pkg.name).toBe("@rylow-ai/cli");
    expect(pkg.bin).toBeDefined();
    expect(pkg.bin.rylow).toBeDefined();
    expect(pkg.engines?.node).toContain(">=22.19");
    // Only tsdown output, the README (and the banner it shows on npm), and LICENSE ship
    // (P01-T04, UX5-DOC-01); no tsc .d.ts/.js leftovers.
    expect(pkg.files).toEqual([
      "dist/**/*.mjs",
      "dist/**/*.wasm",
      "assets/rylow-banner.webp",
      "README.md",
      "LICENSE",
    ]);
    expect(pkg.types).toBeUndefined();
    expect(pkg.main).toBeUndefined();
    expect(pkg.repository?.url).toBe("git+https://github.com/SHAIK-RAIYAN/Rylow.git");
    expect(pkg.license).toBe("AGPL-3.0-only");
  });

  it("verifies generated settings JSON schema is valid and synchronizes with protocol", async () => {
    const schemaPath = path.resolve(process.cwd(), "schemas/settings.schema.json");
    const raw = await fs.readFile(schemaPath, "utf-8");
    const schema = JSON.parse(raw);

    expect(schema).toBeDefined();
    expect(schema.type).toBe("object");
    expect(schema.properties).toBeDefined();
    expect(schema.properties.model).toBeDefined();
    expect(schema.properties.permissions).toBeDefined();
    expect(schema.properties.sandbox).toBeDefined();
    expect(schema.properties.update).toBeDefined();

    // Verify DEFAULT_SETTINGS parses cleanly against schema
    const parsed = settingsSchema.safeParse({});
    expect(parsed.success).toBe(true);
  });

  it("verifies 100% security threat matrix coverage across critical and high threats", () => {
    const coverage = verifyThreatModelCoverage();
    expect(coverage.totalThreats).toBeGreaterThanOrEqual(18);
    expect(coverage.criticalCoverage).toBe(100);
    expect(coverage.highCoverage).toBe(100);
    expect(coverage.allVerified).toBe(true);

    for (const threat of THREAT_MODEL_REGISTRY) {
      expect(threat.verified).toBe(true);
      expect(threat.testIds.length).toBeGreaterThan(0);
    }
  });

  it("verifies Windows sandbox evaluation matrix and architecture decision", () => {
    expect(WINDOWS_SANDBOX_EVALUATION.length).toBe(5);
    const selected = WINDOWS_SANDBOX_EVALUATION.find((o) => o.status === "selected-default");
    expect(selected).toBeDefined();
    expect(selected?.id).toBe("approval-gated-none");
  });

  it("verifies terminal compatibility matrix covers all tier 1-3 environments", () => {
    expect(TERMINAL_COMPATIBILITY_MATRIX.length).toBeGreaterThanOrEqual(13);
    const tier1 = TERMINAL_COMPATIBILITY_MATRIX.filter((t) => t.tier === 1);
    expect(tier1.length).toBeGreaterThanOrEqual(7);
  });

  it("verifies offline performance benchmark suite passes within budget thresholds", async () => {
    const res = await runPerfBenchmark();
    expect(res.passed).toBe(true);
    expect(res.metrics.P16.passed).toBe(true);
    expect(res.metrics.P15.passed).toBe(true);
    expect(res.metrics.P18.passed).toBe(true);
    expect(res.metrics.P5.passed).toBe(true);
    expect(res.metrics.P6.passed).toBe(true);
    expect(res.metrics.P9.passed).toBe(true);
  });
});
