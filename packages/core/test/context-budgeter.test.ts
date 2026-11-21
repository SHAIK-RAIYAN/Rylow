import { performance } from "node:perf_hooks";
import {
  buildContextPacket,
  estimateMessagesTokens,
  estimateTokens,
  scoreFile,
  updateCalibration,
} from "@rylow/core";
import type { CanonicalMessage, TaskLedger } from "@rylow/protocol";
import { createEmptyTaskLedger } from "@rylow/protocol";
import { describe, expect, it } from "vitest";

describe("Token Estimator & Context Budgeter (M2-T02)", () => {
  describe("Token Estimator (L3 Heuristic)", () => {
    it("estimates token counts for ASCII, non-ASCII, and JSON punctuation", () => {
      const asciiText = "function helloWorld() { return 42; }";
      const asciiEst = estimateTokens(asciiText);
      expect(asciiEst).toBeGreaterThan(0);
      expect(asciiEst).toBeLessThan(asciiText.length);

      // JSON punctuation counts with higher token weight
      const jsonText = '{"key":"value","items":[1,2,3,4,5],"status":"ok"}';
      const jsonEst = estimateTokens(jsonText);
      expect(jsonEst).toBeGreaterThan(10);

      // Unicode/CJK characters have higher token density
      const unicodeText = "こんにちは世界！你好世界！안녕 세상!";
      const unicodeEst = estimateTokens(unicodeText);
      expect(unicodeEst).toBeGreaterThan(10);
    });

    it("satisfies P16 performance budget (100k chars <= 10 ms)", () => {
      const largeText = "const x = { id: 1, name: 'rylow' };\n".repeat(3000); // ~110k chars
      expect(largeText.length).toBeGreaterThan(100000);

      // Warm-up run
      estimateTokens(largeText);

      const start = performance.now();
      const count = estimateTokens(largeText);
      const elapsed = performance.now() - start;

      expect(count).toBeGreaterThan(20000);
      // Hard fail threshold per P16 is > 30 ms; budget target is <= 10 ms
      expect(elapsed).toBeLessThan(15);
    });

    it("updates calibration factor k_model via EMA clamped to [0.6, 2.0]", () => {
      let cal = 1.0;
      // Overestimating: actual is fewer tokens than estimated -> calibration decreases
      cal = updateCalibration(cal, 80, 100);
      expect(cal).toBeCloseTo(0.8 * 1.0 + 0.2 * 0.8, 4);

      // Clamping lower bound
      const extremeLow = updateCalibration(0.65, 10, 100);
      expect(extremeLow).toBe(0.6);

      // Clamping upper bound
      const extremeHigh = updateCalibration(1.9, 500, 100);
      expect(extremeHigh).toBe(2.0);
    });

    it("estimates message arrays including tool calls and thinking blocks", () => {
      const messages: CanonicalMessage[] = [
        {
          id: "m1",
          role: "user",
          content: [{ type: "text", text: "Read the readme file" }],
        },
        {
          id: "m2",
          role: "assistant",
          content: [
            { type: "reasoning", text: "I should call read_file" },
            {
              type: "tool_call",
              id: "call_1",
              name: "read_file",
              args: { path: "README.md" },
            },
          ],
        },
      ];

      const est = estimateMessagesTokens(messages);
      expect(est).toBeGreaterThan(15);
    });
  });

  describe("Context Budgeter & Priority Allocation", () => {
    it("calculates effective budget with 5% safety margin", () => {
      const packet = buildContextPacket({
        model: { contextWindow: 200000, maxOutput: 16000 },
        settings: { maxTokens: 200000, reservedOutputTokens: 16000 },
        currentUserMessage: "Hello",
      });

      // effective = Math.floor((200000 - 16000) * 0.95) = Math.floor(184000 * 0.95) = 174800
      expect(packet.effectiveBudget).toBe(174800);
      expect(packet.maxBudget).toBe(200000);
      expect(packet.reservedOutput).toBe(16000);
      expect(packet.manifest.effectiveTokens).toBe(174800);
    });

    it("throws CONTEXT_FIXED_OVERFLOW when stable prefix exceeds effective budget", () => {
      expect(() =>
        buildContextPacket({
          model: { contextWindow: 500, maxOutput: 100 },
          settings: { maxTokens: 500, reservedOutputTokens: 100 },
          systemPrompt: "A".repeat(2000), // ~550 tokens, exceeds effective (500 - 100) * 0.95 = 380
        }),
      ).toThrow("CONTEXT_FIXED_OVERFLOW");
    });

    it("allocates working set files strictly by priority score descending", () => {
      const files = [
        { path: "src/normal.ts", content: "const a = 1;", score: 10 },
        { path: "src/edited.ts", content: "const b = 2;", edited: true, score: 40 },
        { path: "src/read.ts", content: "const c = 3;", readRecently: true, score: 30 },
      ];

      const f0 = files[0];
      const f1 = files[1];
      const f2 = files[2];
      if (!f0 || !f1 || !f2) throw new Error("Candidate files missing");

      expect(scoreFile(f1)).toBe(40);
      expect(scoreFile(f2)).toBe(30);
      expect(scoreFile(f0)).toBe(10);

      const packet = buildContextPacket({
        model: { contextWindow: 200000, maxOutput: 16000 },
        workingFiles: files,
        currentUserMessage: "Test working set order",
      });

      const fileSections = packet.manifest.sections.filter((s) => s.kind === "file");
      expect(fileSections).toHaveLength(3);
      expect(fileSections[0]?.ref).toBe("src/edited.ts");
      expect(fileSections[1]?.ref).toBe("src/read.ts");
      expect(fileSections[2]?.ref).toBe("src/normal.ts");
    });

    it("excludes candidate files that exceed workingSetMaxTokens or budget", () => {
      const files = [
        { path: "src/high.ts", content: "X".repeat(500), score: 50 },
        { path: "src/overflow.ts", content: "Y".repeat(1000), score: 20 },
      ];

      const packet = buildContextPacket({
        model: { contextWindow: 200000, maxOutput: 16000 },
        settings: { workingSetMaxTokens: 200 }, // Capped below 200 tokens
        workingFiles: files,
      });

      const fileSections = packet.manifest.sections.filter((s) => s.kind === "file");
      expect(fileSections).toHaveLength(1);
      expect(fileSections[0]?.ref).toBe("src/high.ts");

      expect(packet.manifest.excluded).toHaveLength(1);
      expect(packet.manifest.excluded[0]?.ref).toBe("src/overflow.ts");
      expect(packet.manifest.excluded[0]?.why).toBe("budget");
    });
  });

  describe("Byte-Identical Stable Prefix Across Turns", () => {
    it("guarantees byte-for-byte identical stable prefix across successive turns", () => {
      const fixedSystem = "You are Rylow, a resilient terminal AI agent.";
      const fixedTools = JSON.stringify([
        { name: "read_file", description: "Reads a file" },
        { name: "write_file", description: "Writes a file" },
      ]);
      const fixedInstructions = "Always follow AGENTS.md instructions.";
      const fixedSkills = "skill-1: test runner\nskill-2: git helper";

      // Turn 1 with initial user prompt and session state
      const packet1 = buildContextPacket({
        model: { contextWindow: 200000, maxOutput: 16000 },
        systemPrompt: fixedSystem,
        toolsJson: fixedTools,
        agentsMdChain: fixedInstructions,
        skillsIndex: fixedSkills,
        environmentBlock: "Date: 2026-11-21T10:00:00Z\nBranch: main",
        currentUserMessage: "First user message: Please inspect the repo",
      });

      // Turn 2 with different timestamp, branch, working files, and user prompt
      const packet2 = buildContextPacket({
        model: { contextWindow: 200000, maxOutput: 16000 },
        systemPrompt: fixedSystem,
        toolsJson: fixedTools,
        agentsMdChain: fixedInstructions,
        skillsIndex: fixedSkills,
        environmentBlock: "Date: 2026-11-21T10:05:30Z\nBranch: feature-login",
        workingFiles: [{ path: "src/auth.ts", content: "export function auth() {}" }],
        currentUserMessage: "Second user message: Now fix the auth bug",
      });

      // The stable prefix (system prompt + tools + instructions + skills) MUST be byte-identical
      expect(packet1.stablePrefixText).toBe(packet2.stablePrefixText);
      expect(Buffer.from(packet1.stablePrefixText)).toEqual(Buffer.from(packet2.stablePrefixText));

      // Sections marked with prefix caching
      const prefixSections = packet1.manifest.sections.filter((s) => s.cache === "prefix");
      expect(prefixSections.map((s) => s.kind)).toEqual([
        "system",
        "tools",
        "instructions",
        "skills-index",
      ]);
    });
  });

  describe("P15 Performance Budget", () => {
    it("satisfies P15: context packet assembly for 128k budget is <= 50 ms", () => {
      const ledger: TaskLedger = createEmptyTaskLedger("Build full-stack app");
      ledger.plan = [
        { id: "t1", title: "Setup router", status: "done" },
        { id: "t2", title: "Add auth guard", status: "in_progress" },
      ];
      ledger.filesChanged = [
        {
          path: "src/router.ts",
          ops: ["create"],
          lastEvent: "evt_1",
          checkpoint: "cp_1",
          symbols: [],
        },
      ];

      const input = {
        model: { contextWindow: 128000, maxOutput: 16000 },
        systemPrompt: "You are Rylow agent.".repeat(20),
        toolsJson: JSON.stringify(
          Array.from({ length: 15 }, (_, i) => ({ name: `tool_${i}`, desc: "desc" })),
        ),
        agentsMdChain: "Guideline line\n".repeat(50),
        skillsIndex: "Skill entry\n".repeat(30),
        ledger,
        workingFiles: Array.from({ length: 10 }, (_, i) => ({
          path: `src/module_${i}.ts`,
          content: `export const mod_${i} = ${i};\n`.repeat(20),
          edited: i % 2 === 0,
        })),
        currentUserMessage: "Run full verification across all modules",
      };

      // Warm-up run
      buildContextPacket(input);

      // Run 20 iterations to measure p95
      const times: number[] = [];
      for (let i = 0; i < 20; i++) {
        const start = performance.now();
        buildContextPacket(input);
        times.push(performance.now() - start);
      }

      times.sort((a, b) => a - b);
      const p95 = times[Math.floor(times.length * 0.95)] ?? 0;

      // P15 budget: <= 50 ms (hard fail > 150 ms)
      expect(p95).toBeLessThan(50);
    });
  });
});
