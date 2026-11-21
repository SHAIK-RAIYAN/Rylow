import { describe, expect, it } from "vitest";
import {
  compactionSummarySchema,
  generateCompactionId,
  renderSummaryMarkdown,
  summaryRefSchema,
} from "../src/index.js";

describe("Protocol CompactionSummary Schema & Formatting", () => {
  it("generates valid compaction IDs with cmp_ prefix", () => {
    const id = generateCompactionId();
    expect(id).toMatch(/^cmp_[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{26}$/i);
  });

  it("validates summary references (event IDs, ranges, path:line)", () => {
    const validRefs = [
      "evt_01JDJ5K6M7N8P9Q0R1S2T3U4V5",
      "evt_01JDJ5K6M7N8P9Q0R1S2T3U4V5..evt_01JDJ5K6M7N8P9Q0R1S2T3U4V9",
      "src/index.ts:42",
      "packages/core/src/ledger.ts:10-25",
    ];
    for (const ref of validRefs) {
      expect(summaryRefSchema.safeParse(ref).success).toBe(true);
    }

    const invalidRefs = ["invalid_ref", "evt_short", "with spaces:12"];
    for (const ref of invalidRefs) {
      expect(summaryRefSchema.safeParse(ref).success).toBe(false);
    }
  });

  it("validates and parses a full CompactionSummary object", () => {
    const validSummary = {
      id: generateCompactionId(),
      span: {
        from: "evt_01JDJ5K6M7N8P9Q0R1S2T3U4V1",
        to: "evt_01JDJ5K6M7N8P9Q0R1S2T3U4V5",
        turns: 4,
        tokensBefore: 24500,
      },
      objective: "Implement authentication and session handling",
      constraints: [{ text: "Never use lodash", refs: ["evt_01JDJ5K6M7N8P9Q0R1S2T3U4V1"] }],
      completed: [{ text: "Created token estimator", refs: ["evt_01JDJ5K6M7N8P9Q0R1S2T3U4V2"] }],
      currentState: "Token budgeting complete, starting compaction implementation.",
      decisions: [
        {
          text: "Use Crockford Base32 for ULIDs",
          rationale: "Consistent canonical identifiers across all systems",
          refs: ["evt_01JDJ5K6M7N8P9Q0R1S2T3U4V3"],
        },
      ],
      filesAndSymbols: [
        {
          path: "packages/core/src/estimator.ts",
          symbols: ["estimateTokens", "updateCalibration"],
          change: "created",
        },
      ],
      commands: [
        {
          cmd: "npm test",
          outcome: "passed (445 tests)",
          refs: ["evt_01JDJ5K6M7N8P9Q0R1S2T3U4V4"],
        },
      ],
      tests: [
        {
          what: "npm test",
          status: "pass" as const,
          refs: ["evt_01JDJ5K6M7N8P9Q0R1S2T3U4V4"],
        },
      ],
      remaining: ["Implement T1 compaction driver", "Implement /compact command"],
      blockers: [],
      assumptions: ["All tests run offline"],
      userPreferencesStated: [
        {
          text: "Use pnpm or npm, never yarn",
          refs: ["evt_01JDJ5K6M7N8P9Q0R1S2T3U4V1"],
        },
      ],
      errorsSeen: [
        {
          message: "Type overlap error in block.arguments",
          resolved: true,
          refs: ["evt_01JDJ5K6M7N8P9Q0R1S2T3U4V3"],
        },
      ],
      nextActions: ["Write compaction-t1.ts", "Add unit tests"],
      uncertain: [],
      trust: "project" as const,
      model: "mock-summarizer",
      createdAt: new Date().toISOString(),
    };

    const parsed = compactionSummarySchema.parse(validSummary);
    expect(parsed.id).toBe(validSummary.id);
    expect(parsed.span.turns).toBe(4);

    const md = renderSummaryMarkdown(parsed);
    expect(md).toContain(`### Compaction Summary [${validSummary.id}]`);
    expect(md).toContain("Never use lodash");
    expect(md).toContain("Use Crockford Base32 for ULIDs");
    expect(md).toContain("npm test");
    expect(md).toContain("Use pnpm or npm, never yarn");
  });
});
