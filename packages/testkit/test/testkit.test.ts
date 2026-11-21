import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createDeterministicIdGenerator,
  createFixture,
  createSeededRandom,
  FakeClock,
} from "../src/index.js";

describe("Testkit module", () => {
  describe("FakeClock", () => {
    it("advances and sets fake time deterministically", () => {
      const clock = new FakeClock(1000);
      expect(clock.now()).toBe(1000);
      expect(clock.iso()).toBe(new Date(1000).toISOString());

      clock.advance(500);
      expect(clock.now()).toBe(1500);

      clock.setTime(5000);
      expect(clock.now()).toBe(5000);

      expect(() => clock.advance(-100)).toThrow();
    });

    it("installs and uninstalls global Date.now() override", () => {
      const clock = new FakeClock(2000);
      clock.install();
      expect(Date.now()).toBe(2000);
      clock.advance(1000);
      expect(Date.now()).toBe(3000);
      clock.uninstall();
      expect(Date.now()).toBeGreaterThan(1000000);
    });
  });

  describe("Deterministic IDs", () => {
    it("produces identical IDs with same seed", () => {
      const gen1 = createDeterministicIdGenerator(12345);
      const gen2 = createDeterministicIdGenerator(12345);

      expect(gen1.nextEventId()).toBe(gen2.nextEventId());
      expect(gen1.nextSessionId()).toBe(gen2.nextSessionId());
      expect(gen1.nextAgentId()).toBe(gen2.nextAgentId());
      expect(gen1.nextArtifactId()).toBe(gen2.nextArtifactId());
      expect(gen1.nextId("call")).toBe(gen2.nextId("call"));
    });

    it("seeded RNG produces deterministic sequence", () => {
      const rng1 = createSeededRandom(99);
      const rng2 = createSeededRandom(99);
      for (let i = 0; i < 5; i++) {
        expect(rng1()).toBe(rng2());
      }
    });
  });

  describe("Fixture builder", () => {
    it("creates a git fixture with deterministic commit SHA", () => {
      const fixture = createFixture("ts-small", { git: true });
      expect(fs.existsSync(fixture.root)).toBe(true);
      expect(fixture.commitSha).toBeDefined();
      expect(typeof fixture.commitSha).toBe("string");
      expect(fixture.commitSha?.length).toBe(40);

      const mathFile = `${fixture.root}/src/math.ts`;
      expect(fs.existsSync(mathFile)).toBe(true);

      // Verify that another fixture with same files and git options produces the identical commit SHA
      const fixture2 = createFixture("ts-small", { git: true });
      expect(fixture2.commitSha).toBe(fixture.commitSha);

      fixture.cleanup();
      fixture2.cleanup();
      expect(fs.existsSync(fixture.root)).toBe(false);
    });
  });
});
