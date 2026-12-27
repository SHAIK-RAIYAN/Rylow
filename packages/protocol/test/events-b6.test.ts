import { describe, expect, it } from "vitest";
import { rylowEventSchema } from "../src/events.js";
import { generateEventId, generateSessionId } from "../src/ids.js";
import { delegateInputSchema } from "../src/subagent.js";

const env = () => ({
  v: 1 as const,
  id: generateEventId(),
  ts: new Date().toISOString(),
  session: generateSessionId(),
  agent: "main" as const,
});

describe("B6 additive protocol", () => {
  it("accepts mode.changed and rejects an unknown mode", () => {
    expect(
      rylowEventSchema.safeParse({
        ...env(),
        type: "mode.changed",
        data: { previousMode: "yolo", newMode: "ask" },
      }).success,
    ).toBe(true);
    expect(
      rylowEventSchema.safeParse({ ...env(), type: "mode.changed", data: { newMode: "root" } })
        .success,
    ).toBe(false);
  });

  it("accepts session.forked for a fork and a rewind", () => {
    const from = generateSessionId();
    expect(
      rylowEventSchema.safeParse({
        ...env(),
        type: "session.forked",
        data: { fromSessionId: from, kind: "fork" },
      }).success,
    ).toBe(true);
    expect(
      rylowEventSchema.safeParse({
        ...env(),
        type: "session.forked",
        data: {
          fromSessionId: from,
          atEventId: generateEventId(),
          kind: "rewind",
          restoredCheckpointId: "cp_1",
        },
      }).success,
    ).toBe(true);
  });

  it("lets a delegate spec name an agent and leave the role empty", () => {
    const parsed = delegateInputSchema.parse({
      agents: [{ agent: "explore", task: "Map the auth module." }],
    });
    expect(parsed.agents[0]?.agent).toBe("explore");
    expect(parsed.agents[0]?.role).toBe("");
  });
});
