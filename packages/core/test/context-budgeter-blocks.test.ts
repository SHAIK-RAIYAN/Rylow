import { validateToolPairIntegrity } from "@rylow/ai";
import type { CanonicalMessage } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { buildContextPacket, sliceRecentTurns } from "../src/context/budgeter.js";
import { estimateMessagesTokens } from "../src/context/estimator.js";

const text = (role: "user" | "assistant", t: string): CanonicalMessage => ({
  role,
  content: [{ type: "text", text: t }],
});
const call = (i: number): CanonicalMessage => ({
  role: "assistant",
  content: [{ type: "tool_call", id: `c${i}`, name: "read_file", args: { path: `f${i}` } }],
});
const result = (i: number, body: string): CanonicalMessage => ({
  role: "tool",
  content: [
    { type: "tool_result", toolCallId: `c${i}`, name: "read_file", content: body, ok: true },
  ],
});

function history(turns: number, body = "x"): CanonicalMessage[] {
  const out: CanonicalMessage[] = [text("user", "task")];
  for (let i = 0; i < turns; i++) out.push(call(i), result(i, body));
  out.push(text("assistant", "done"));
  return out;
}

describe("budgeter blocks and history (P10-T06)", () => {
  it("keeps volatile data and tools out of the cacheable system blocks", () => {
    const packet = buildContextPacket({
      model: { contextWindow: 100000, maxOutput: 4000 },
      systemPrompt: "SYS",
      toolsJson: '[{"name":"TOOLS_JSON_MARKER"}]',
      environmentBlock: "Date: ENV_MARKER",
      workingFiles: [{ path: "a.ts", content: "WORKING_FILE" }],
      currentUserMessage: "do it",
    });
    expect(packet.system.length).toBe(2);
    expect(packet.system.every((b) => b.cache)).toBe(true);
    const sys = packet.system.map((b) => b.text).join("\n");
    expect(sys).not.toContain("TOOLS_JSON_MARKER");
    expect(sys).not.toContain("ENV_MARKER");
    expect(packet.system[1]?.text).toContain("WORKING_FILE");
    const last = packet.messages.at(-1);
    expect(last?.role).toBe("user");
    expect(JSON.stringify(last)).toContain("ENV_MARKER");
    expect(packet.messages.every((m) => m.role !== "system")).toBe(true);
  });

  it("slices history at turn boundaries and never orphans a tool result", () => {
    const sliced = sliceRecentTurns(history(6), 4);
    expect(sliced[0]?.role).not.toBe("tool");
    expect(validateToolPairIntegrity(sliced).errors).toEqual([]);
    const packet = buildContextPacket({
      model: { contextWindow: 100000, maxOutput: 4000 },
      recentMessages: history(6),
      settings: { recentTurns: 3 },
    });
    expect(packet.messages[0]?.role).not.toBe("tool");
    expect(validateToolPairIntegrity(packet.messages).errors).toEqual([]);
  });

  it("counts kept messages in usedTokens and drops the oldest turns to fit", () => {
    const big = "word ".repeat(2000);
    const msgs = history(8, big);
    const roomy = buildContextPacket({
      model: { contextWindow: 200000, maxOutput: 4000 },
      recentMessages: msgs,
      settings: { recentTurns: 20 },
    });
    expect(roomy.estimatedInput).toBeGreaterThanOrEqual(estimateMessagesTokens(msgs));
    const tight = buildContextPacket({
      model: { contextWindow: 9000, maxOutput: 1000 },
      settings: { maxTokens: 9000, reservedOutputTokens: 1000, recentTurns: 20 },
      recentMessages: msgs,
    });
    expect(tight.estimatedInput).toBeLessThanOrEqual(tight.effectiveBudget);
    expect(tight.messages.length).toBeLessThan(msgs.length);
    expect(tight.manifest.excluded.some((x) => x.kind === "older-turns")).toBe(true);
    expect(validateToolPairIntegrity(tight.messages).errors).toEqual([]);
  });
});
