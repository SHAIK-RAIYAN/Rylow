import { describe, expect, it } from "vitest";
import { createEmptyTaskLedger, ledgerItemStatusSchema, taskLedgerSchema } from "../src/ledger.js";

describe("ledger schema", () => {
  it("validates empty ledger default constructor", () => {
    const empty = createEmptyTaskLedger("Test objective");
    expect(empty.objective).toBe("Test objective");
    expect(empty.version).toBe(1);
    expect(empty.plan).toHaveLength(0);

    const parsed = taskLedgerSchema.parse(empty);
    expect(parsed.objective).toBe("Test objective");
  });

  it("validates ledger statuses", () => {
    expect(ledgerItemStatusSchema.parse("pending")).toBe("pending");
    expect(ledgerItemStatusSchema.parse("in_progress")).toBe("in_progress");
    expect(ledgerItemStatusSchema.parse("done")).toBe("done");
    expect(ledgerItemStatusSchema.parse("blocked")).toBe("blocked");
    expect(ledgerItemStatusSchema.parse("dropped")).toBe("dropped");
    expect(() => ledgerItemStatusSchema.parse("invalid")).toThrow();
  });

  it("validates full ledger with deterministic and model-maintained fields", () => {
    const ledger = taskLedgerSchema.parse({
      objective: "Build Rylow session store",
      constraints: [{ text: "No paid APIs", source: "AGENTS.md:10" }],
      plan: [
        {
          id: "t1",
          title: "Session store JSONL append",
          status: "done",
          evidence: ["evt_01"],
        },
      ],
      decisions: [
        {
          id: "d1",
          text: "Use buffered writes with selective fsync",
          rationale: "Meet P21 and P22 budgets",
          source: ["evt_01"],
        },
      ],
      openQuestions: [{ id: "q1", text: "SQLite in memory?", askedUser: false }],
      assumptions: [{ text: "Node >= 22.19" }],
      blockers: [],
      filesChanged: [
        {
          path: "packages/core/src/session/store.ts",
          ops: ["create"],
          lastEvent: "evt_02",
          checkpoint: "cp_01",
        },
      ],
      commands: [
        {
          cmd: "npm test",
          exitCode: 0,
          durationMs: 120,
          event: "evt_03",
          outputDigest: "sha256:abc",
        },
      ],
      checks: [
        {
          kind: "test",
          command: "vitest run",
          status: "pass",
          event: "evt_04",
          atFilesVersion: "hash_01",
        },
      ],
      checkpoints: [{ id: "cp_01", event: "evt_05", label: "Initial checkpoint" }],
      subagents: [],
      compactions: [],
      version: 1,
    });

    expect(ledger.plan[0]?.status).toBe("done");
    expect(ledger.filesChanged[0]?.ops).toContain("create");
  });
});
