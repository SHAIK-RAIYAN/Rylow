import {
  type CompactionSummary,
  createEmptyTaskLedger,
  generateEventId,
  generateSessionId,
  type RylowEvent,
} from "@rylow/protocol";
import { createMockSummarizer } from "@rylow/testkit";
import { describe, expect, it } from "vitest";
import {
  executeCompactionT1,
  selectT1Span,
  validateAndCrossCheckSummary,
} from "../src/context/compaction-t1.js";

function makeTurnEvents(turnIndex: number, sessionId = generateSessionId()): RylowEvent[] {
  const startId = generateEventId();
  const userMsgId = generateEventId();
  const asstMsgId = generateEventId();
  const completeId = generateEventId();

  return [
    {
      v: 1,
      id: startId,
      ts: new Date(Date.now() + turnIndex * 1000).toISOString(),
      session: sessionId,
      agent: "main",
      type: "turn.started",
      data: { turnId: generateEventId(), turnIndex, userPrompt: `User turn ${turnIndex}` },
    },
    {
      v: 1,
      id: userMsgId,
      ts: new Date(Date.now() + turnIndex * 1000 + 100).toISOString(),
      session: sessionId,
      agent: "main",
      type: "user.message",
      data: { message: `Do step ${turnIndex}` },
    },
    {
      v: 1,
      id: asstMsgId,
      ts: new Date(Date.now() + turnIndex * 1000 + 200).toISOString(),
      session: sessionId,
      agent: "main",
      type: "agent.completed",
      data: { agentId: "main", result: `Completed step ${turnIndex}` },
    },
    {
      v: 1,
      id: completeId,
      ts: new Date(Date.now() + turnIndex * 1000 + 300).toISOString(),
      session: sessionId,
      agent: "main",
      type: "turn.completed",
      data: { turnId: generateEventId(), turnIndex, usage: { totalTokens: 500 } },
    },
  ];
}

describe("Compaction T1: Structured Summaries & Ledger Cross-Check (M2-T04)", () => {
  it("selects correct uncompacted span preserving recentTurns", () => {
    // 5 turns total, recentTurns = 3 => candidate turns = 5 - 3 = 2 (turns 1 and 2)
    const events: RylowEvent[] = [];
    for (let i = 1; i <= 5; i++) {
      events.push(...makeTurnEvents(i));
    }

    const span = selectT1Span(events, { recentTurns: 3 });
    expect(span).not.toBeNull();
    if (!span) throw new Error("Expected span");

    expect(span.turns).toBe(2);
    expect(span.fromTurn).toBe(1);
    expect(span.toTurn).toBe(2);

    // If only 3 turns total and recentTurns = 3 => candidate turns = 0 => returns null
    const shortEvents = events.slice(0, 12); // 3 turns * 4 events
    const shortSpan = selectT1Span(shortEvents, { recentTurns: 3 });
    expect(shortSpan).toBeNull();
  });

  it("validates summary, corrects test status mismatch, auto-inserts missing files, and demotes premature done", async () => {
    const sessionId = generateSessionId();
    const events: RylowEvent[] = [];
    for (let i = 1; i <= 6; i++) {
      events.push(...makeTurnEvents(i, sessionId));
    }

    const span = selectT1Span(events, { recentTurns: 3 });
    if (!span) throw new Error("Expected span");

    const ledger = createEmptyTaskLedger("Build authentication module");
    const lastEvt = span.eventIds[2] ?? span.from;
    const checkEvt = span.eventIds[3] ?? span.to;

    // File changed in span
    ledger.filesChanged.push({
      path: "src/auth.ts",
      ops: ["create", "edit"],
      lastEvent: lastEvt,
      checkpoint: "cp_1",
      symbols: ["login", "logout"],
    });

    // Check with fail status in ledger
    ledger.checks.push({
      kind: "test",
      command: "npm test",
      status: "fail",
      failing: ["test/auth.test.ts:45"],
      event: checkEvt,
      atFilesVersion: "hash1",
    });

    // Plan item still in_progress in ledger
    ledger.plan.push({
      id: "t1",
      title: "Complete OAuth flow",
      status: "in_progress",
      acceptance: "Tokens refresh",
      evidence: [],
    });

    // Summarizer claims:
    // 1. Omitted src/auth.ts
    // 2. npm test passed
    // 3. "Complete OAuth flow" is done
    // 4. Contains a dangling ref
    const summarizer = createMockSummarizer({
      omitFiles: ["src/auth.ts"],
      testStatusMismatch: { what: "npm test", status: "pass" },
      prematureDonePlanItem: "Complete OAuth flow",
      danglingRefs: ["evt_01JDJ5K6M7N8P9Q0R1S2T3U999"],
    });

    const rawResponse = await summarizer({
      prompt: "test",
      span,
      ledger,
    });
    const candidateJson = JSON.parse(rawResponse);

    const validEventIds = new Set(events.map((e) => e.id));
    const { summary, warnings } = validateAndCrossCheckSummary(candidateJson, {
      span,
      ledger,
      validEventIds,
    });

    // 1. Missing file auto-inserted
    const fileEntry = summary.filesAndSymbols.find((f) => f.path === "src/auth.ts");
    expect(fileEntry).toBeDefined();
    expect(fileEntry?.change).toContain("(auto) modified");
    expect(warnings.some((w) => w.includes("Auto-inserted missing file"))).toBe(true);

    // 2. Test status corrected from pass to ledger's fail
    const testEntry = summary.tests.find((t) => t.what === "npm test");
    expect(testEntry?.status).toBe("fail");
    expect(warnings.some((w) => w.includes("Corrected test status"))).toBe(true);

    // 3. Premature done plan item demoted to remaining
    expect(summary.remaining).toContain("Complete OAuth flow");
    expect(warnings.some((w) => w.includes("Demoted plan item"))).toBe(true);

    // 4. Dangling ref removed
    expect(warnings.some((w) => w.includes("Removed dangling reference"))).toBe(true);
  });

  it("retries on schema error and succeeds on second attempt", async () => {
    const events: RylowEvent[] = [];
    for (let i = 1; i <= 6; i++) {
      events.push(...makeTurnEvents(i));
    }
    const ledger = createEmptyTaskLedger("Refactor data layer");

    // Fails validation on attempt 1, succeeds on attempt 2
    const summarizer = createMockSummarizer({ failValidationTimes: 1 });

    const result = await executeCompactionT1({
      events,
      ledger,
      summarizer,
    });

    expect(result).not.toBeNull();
    if (!result) throw new Error("Expected result");

    expect(result.retried).toBe(true);
    expect(result.fallbackUsed).toBe(false);
    expect(result.summary.objective).toContain("Refactor data layer");
  });

  it("resorts to deterministic fallback summary when summarizer fails twice", async () => {
    const events: RylowEvent[] = [];
    for (let i = 1; i <= 6; i++) {
      events.push(...makeTurnEvents(i));
    }
    const ledger = createEmptyTaskLedger("Fix critical deadlock");
    ledger.plan.push({
      id: "t1",
      title: "Identify mutex contention",
      status: "done",
      evidence: [events[2]?.id ?? "evt_default"],
    });

    // Fails validation twice
    const summarizer = createMockSummarizer({ failValidationTimes: 2 });

    const result = await executeCompactionT1({
      events,
      ledger,
      summarizer,
    });

    expect(result).not.toBeNull();
    if (!result) throw new Error("Expected result");

    expect(result.retried).toBe(true);
    expect(result.fallbackUsed).toBe(true);
    expect(result.summary.model).toBe("deterministic");
    expect(result.summary.objective).toBe("Fix critical deadlock");
    expect(result.summary.completed.some((c) => c.text === "Identify mutex contention")).toBe(true);
  });

  it("handles 4 consecutive compactions in a long session with epoch merging", async () => {
    // 20 turns total
    const events: RylowEvent[] = [];
    for (let i = 1; i <= 20; i++) {
      events.push(...makeTurnEvents(i));
    }

    const ledger = createEmptyTaskLedger("Multi-epoch long project");
    ledger.constraints.push({ text: "Never use lodash", source: "AGENTS.md:1" });
    ledger.decisions.push({
      id: "D1",
      text: "Use SQLite FTS5 for search",
      rationale: "Zero native binary dependency",
      source: [events[0]?.id ?? "evt_default"],
    });

    const summarizer = createMockSummarizer();
    let summaries: CompactionSummary[] = [];

    // Run 4 consecutive compactions simulating long sessions
    for (let cycle = 1; cycle <= 4; cycle++) {
      // 5 turns + cycle * 3 turns = 8, 11, 14, 17 turns (each turn has 4 events)
      const totalTurnsInCycle = 5 + cycle * 3;
      const currentEvents = events.slice(0, totalTurnsInCycle * 4);
      const result = await executeCompactionT1({
        events: currentEvents,
        ledger,
        summarizer,
        previousSummaries: summaries,
        config: { maxSummaries: 4, recentTurns: 2 },
      });

      expect(result).not.toBeNull();
      if (!result) throw new Error(`Expected result in cycle ${cycle}`);

      summaries = result.allSummaries;
      expect(summaries.length).toBeLessThanOrEqual(4);
    }

    // At cycle 4 (when length reaches maxSummaries=4), epoch merge collapses oldest 2
    expect(summaries.length).toBe(3); // 4 added, 2 merged -> 3 remaining
    const oldestMerged = summaries[0];
    if (!oldestMerged) throw new Error("Expected oldestMerged summary");
    expect(oldestMerged.model).toContain("epoch-merge");

    // Verify pinned constraints and user preferences are preserved verbatim
    expect(oldestMerged.constraints.some((c) => c.text === "Never use lodash")).toBe(true);
  });
});
