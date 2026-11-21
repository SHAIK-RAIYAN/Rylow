import {
  calculateMedian,
  compactToolResultsT0,
  projectNextTurnTokens,
  shouldTriggerT0,
} from "@rylow/core";
import type { CanonicalMessage } from "@rylow/protocol";
import { describe, expect, it } from "vitest";

describe("Compaction T0 — Tool Output Clearing (M2-T03)", () => {
  describe("Trigger Math & Projection", () => {
    it("calculates median of recent tool output tokens", () => {
      expect(calculateMedian([])).toBe(0);
      expect(calculateMedian([100])).toBe(100);
      expect(calculateMedian([100, 200, 300])).toBe(200);
      expect(calculateMedian([100, 200, 300, 400])).toBe(250);
      expect(calculateMedian([500, 100, 200, 800, 300])).toBe(300);
    });

    it("projects next turn tokens using median of last 5 tool outputs", () => {
      const recentOutputs = [150, 400, 200, 350, 600]; // median is 350
      const currentInput = 10000;
      const projected = projectNextTurnTokens(currentInput, recentOutputs);
      expect(projected).toBe(10350);
    });

    it("triggers T0 when projected tokens exceed compactAt * effectiveBudget", () => {
      const effectiveBudget = 100000;
      const compactAt = 0.75; // threshold = 75,000

      expect(shouldTriggerT0(70000, effectiveBudget, compactAt)).toBe(false);
      expect(shouldTriggerT0(75000, effectiveBudget, compactAt)).toBe(false);
      expect(shouldTriggerT0(75001, effectiveBudget, compactAt)).toBe(true);
      expect(shouldTriggerT0(90000, effectiveBudget, compactAt)).toBe(true);

      // Custom compactAt threshold
      expect(shouldTriggerT0(81000, effectiveBudget, 0.8)).toBe(true);
      expect(shouldTriggerT0(79000, effectiveBudget, 0.8)).toBe(false);
    });
  });

  describe("T0 Tool Output Elision", () => {
    it("elides large tool outputs older than recentTurns and preserves pairs", () => {
      const messages: CanonicalMessage[] = [];

      // Generate 10 turns of alternating user, assistant, and tool messages
      for (let turn = 1; turn <= 10; turn++) {
        messages.push({
          id: `msg_u_${turn}`,
          role: "user",
          content: [{ type: "text", text: `User turn ${turn}` }],
        });

        messages.push({
          id: `msg_a_${turn}`,
          role: "assistant",
          content: [
            {
              type: "tool_call",
              id: `call_${turn}`,
              name: "read_file",
              args: { path: `file_${turn}.ts` },
            },
          ],
        });

        // 1000 chars of output (~280 tokens, > 200 min threshold)
        const output = `Result from file_${turn}.ts:\n${"export const data = 42;\n".repeat(40)}`;

        messages.push({
          id: `evt_tool_${turn}`,
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolCallId: `call_${turn}`,
              name: "read_file",
              content: output,
              ok: true,
            },
          ],
        });
      }

      // Compact with recentTurns: 4 (turns 7, 8, 9, 10 are recent; turns 1-6 are eligible)
      const res = compactToolResultsT0(messages, {
        recentTurns: 4,
        minTokensToElide: 200,
      });

      expect(res.tokensSaved).toBeGreaterThan(1000);
      expect(res.elidedResults.length).toBeGreaterThan(0);

      // Verify that eligible old turns (turns 1-6) were elided
      const toolMsg1 = res.messages.find((m) => m.id === "evt_tool_1");
      expect(toolMsg1).toBeDefined();
      const block1 = toolMsg1?.content[0];
      expect(block1?.type).toBe("tool_result");
      if (block1?.type === "tool_result") {
        expect(block1.content).toContain("⟦elided: read_file → ok");
        expect(block1.content).toContain("recall id=evt_tool_1⟧");
        expect(block1.toolCallId).toBe("call_1");
        expect(block1.name).toBe("read_file");
      }

      // Verify that recent turns (e.g. turn 9 or 10) were NOT elided
      const toolMsg10 = res.messages.find((m) => m.id === "evt_tool_10");
      expect(toolMsg10).toBeDefined();
      const block10 = toolMsg10?.content[0];
      if (block10?.type === "tool_result") {
        expect(block10.content).not.toContain("⟦elided:");
        expect(block10.content).toContain("Result from file_10.ts");
      }
    });

    it("does not elide small tool outputs (< 200 tokens) even in old turns", () => {
      const messages: CanonicalMessage[] = [
        {
          id: "msg_u_1",
          role: "user",
          content: [{ type: "text", text: "Check status" }],
        },
        {
          id: "msg_a_1",
          role: "assistant",
          content: [{ type: "tool_call", id: "call_1", name: "git_status", args: {} }],
        },
        {
          id: "evt_tool_1",
          role: "tool",
          content: [
            {
              type: "tool_result",
              toolCallId: "call_1",
              name: "git_status",
              content: "Clean working tree, nothing to commit.", // ~10 tokens
              ok: true,
            },
          ],
        },
        // Turn 2
        { id: "msg_u_2", role: "user", content: [{ type: "text", text: "ok" }] },
        { id: "msg_a_2", role: "assistant", content: [{ type: "text", text: "done" }] },
      ];

      const res = compactToolResultsT0(messages, {
        recentTurns: 1,
        minTokensToElide: 200,
      });

      expect(res.tokensSaved).toBe(0);
      expect(res.elidedResults).toHaveLength(0);

      const block = res.messages[2]?.content[0];
      if (block?.type === "tool_result") {
        expect(block.content).toBe("Clean working tree, nothing to commit.");
      }
    });
  });
});
