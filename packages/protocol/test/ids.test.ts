import { describe, expect, it } from "vitest";
import {
  agentIdSchema,
  artifactIdSchema,
  eventIdSchema,
  generateAgentId,
  generateArtifactId,
  generateEventId,
  generateId,
  generateSessionId,
  generateTurnId,
  generateUlid,
  isValidUlid,
  sessionIdSchema,
  toolCallIdSchema,
  turnIdSchema,
  ulidSchema,
} from "../src/ids.js";

describe("IDs module", () => {
  it("generates and validates standard 26-character Crockford ULIDs", () => {
    const ulid = generateUlid();
    expect(ulid).toHaveLength(26);
    expect(isValidUlid(ulid)).toBe(true);
    expect(() => ulidSchema.parse(ulid)).not.toThrow();

    const seededUlid = generateUlid(1700000000000);
    expect(seededUlid).toHaveLength(26);
    expect(isValidUlid(seededUlid)).toBe(true);

    expect(isValidUlid("too-short")).toBe(false);
    expect(isValidUlid("0123456789012345678901234I")).toBe(false); // 'I' is not Crockford Base32
  });

  it("generates and parses valid prefixed IDs", () => {
    const evt = generateEventId();
    expect(evt.startsWith("evt_")).toBe(true);
    expect(eventIdSchema.parse(evt)).toBe(evt);

    const ses = generateSessionId();
    expect(ses.startsWith("ses_")).toBe(true);
    expect(sessionIdSchema.parse(ses)).toBe(ses);

    const agt = generateAgentId();
    expect(agt.startsWith("agt_")).toBe(true);
    expect(agentIdSchema.parse(agt)).toBe(agt);
    expect(agentIdSchema.parse("main")).toBe("main");

    const art = generateArtifactId();
    expect(art.startsWith("art_")).toBe(true);
    expect(artifactIdSchema.parse(art)).toBe(art);

    const turn = generateTurnId();
    expect(turn.startsWith("turn_")).toBe(true);
    expect(turnIdSchema.parse(turn)).toBe(turn);

    const custom = generateId("custom", 12345);
    expect(custom.startsWith("custom_")).toBe(true);

    expect(toolCallIdSchema.parse("call_123")).toBe("call_123");
  });

  it("rejects invalid ID formats", () => {
    expect(() => eventIdSchema.parse("invalid_id")).toThrow();
    expect(() => eventIdSchema.parse("evt_123")).toThrow();
    expect(() => sessionIdSchema.parse("ses_short")).toThrow();
    expect(() => agentIdSchema.parse("agt_invalid")).toThrow();
    expect(() => agentIdSchema.parse("other")).toThrow();
    expect(() => artifactIdSchema.parse("art_123")).toThrow();
    expect(() => turnIdSchema.parse("turn_123")).toThrow();
    expect(() => toolCallIdSchema.parse("")).toThrow();
  });
});
