import * as fs from "node:fs/promises";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { THREAT_MODEL_REGISTRY, verifyThreatModelCoverage } from "../src/threat-matrix.js";

describe("Threat Model Review & Security Test Mapping (M6-T01)", () => {
  it("verifies 100% coverage across all 12 threat categories", () => {
    const stats = verifyThreatModelCoverage();

    expect(stats.totalThreats).toBeGreaterThanOrEqual(12);
    expect(stats.totalMappedTests).toBeGreaterThanOrEqual(30);
    expect(stats.criticalCoverage).toBe(100);
    expect(stats.highCoverage).toBe(100);
    expect(stats.mediumCoverage).toBe(100);
    expect(stats.allVerified).toBe(true);
  });

  it("ensures every referenced test file in the threat registry exists on disk", async () => {
    for (const threat of THREAT_MODEL_REGISTRY) {
      const fullPath = path.resolve(process.cwd(), threat.testFile);
      const stat = await fs.stat(fullPath);
      expect(stat.isFile()).toBe(true);
    }
  });

  it("ensures every threat has explicit test IDs and clear mitigation documentation", () => {
    for (const threat of THREAT_MODEL_REGISTRY) {
      expect(threat.id).toMatch(/^T-[A-Z]+-\d+$/);
      expect(threat.testIds.length).toBeGreaterThan(0);
      expect(threat.mitigation.length).toBeGreaterThan(15);
      expect(threat.verified).toBe(true);
    }
  });
});
