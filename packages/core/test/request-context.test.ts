import { VOLATILE_CONTEXT_OPEN } from "@rylow/ai";
import { type CanonicalMessage, createEmptyTaskLedger } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import {
  attachVolatileTail,
  buildRequestContext,
  buildVolatileText,
  cacheStats,
  compactionThresholds,
  findSupersededReads,
  MaskState,
  recentTurnsForTail,
} from "../src/context/request-context.js";
import { buildSystemPrompt } from "../src/context/system-prompt.js";

const BIG = "export const data = 42;\n".repeat(80);

function turn(n: number, tool = "read_file", path = `f${n}.ts`): CanonicalMessage[] {
  return [
    { id: `u${n}`, role: "user", content: [{ type: "text", text: `turn ${n}` }] },
    {
      id: `a${n}`,
      role: "assistant",
      content: [{ type: "tool_call", id: `c${n}`, name: tool, args: { path } }],
    },
    {
      id: `t${n}`,
      role: "tool",
      content: [
        {
          type: "tool_result",
          toolCallId: `c${n}`,
          name: tool,
          content: `${BIG}// ${n}`,
          ok: true,
        },
      ],
    },
  ];
}
const history = (n: number) => Array.from({ length: n }, (_, i) => turn(i + 1)).flat();

describe("thresholds (UX3-B2)", () => {
  it("uses 0.60 / 0.80 of the effective window on a big window", () => {
    const t = compactionThresholds(100_000);
    expect(t.t1).toBe(80_000);
    expect(t.t0).toBe(60_000);
  });

  it("keeps a free-space floor on small windows", () => {
    const t = compactionThresholds(20_000);
    expect(t.t1).toBeLessThanOrEqual(20_000 - 5_000);
    expect(t.t0).toBeLessThan(t.t1);
  });
});

describe("recentTurnsForTail (UX3-B2)", () => {
  it("covers a token tail, not a fixed number of turns", () => {
    const msgs = history(10);
    expect(recentTurnsForTail(msgs, 1)).toBe(1);
    expect(recentTurnsForTail(msgs, 100_000)).toBe(10);
    expect(recentTurnsForTail(msgs, 100_000, 1)).toBeGreaterThanOrEqual(1);
  });
});

describe("volatile tail (UX3-B2)", () => {
  it("rides on the last user turn, or a new user message after a tool result", () => {
    const withUser = attachVolatileTail(
      [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      "L",
    );
    expect(withUser).toHaveLength(1);
    expect(withUser[0]?.content).toHaveLength(2);
    const afterTool = attachVolatileTail(history(1), "L");
    expect(afterTool.at(-1)?.role).toBe("user");
    const last = afterTool.at(-1)?.content[0];
    expect(last?.type === "text" && last.text.startsWith(VOLATILE_CONTEXT_OPEN)).toBe(true);
    expect(attachVolatileTail(history(1), "  ")).toHaveLength(3);
  });

  it("does not modify the input history", () => {
    const base: CanonicalMessage[] = [{ role: "user", content: [{ type: "text", text: "hi" }] }];
    attachVolatileTail(base, "L");
    expect(base[0]?.content).toHaveLength(1);
  });
});

describe("static prompt stays byte-stable (UX3-B2)", () => {
  const base = {
    workspaceRoot: "/w",
    platform: "linux" as const,
    shell: { name: "bash", supportsAndAnd: true },
    mode: "ask" as const,
    model: "m",
    toolNames: ["shell"],
    isGitRepo: true,
  };
  it("does not change with the date or the git branch", () => {
    const a = buildSystemPrompt({ ...base, date: "2026-01-01", gitBranch: "main" });
    const b = buildSystemPrompt({ ...base, date: "2026-12-31", gitBranch: "feature/x" });
    expect(a).toBe(b);
  });
  it("the volatile block carries the date, branch and ledger", () => {
    const ledger = createEmptyTaskLedger("ship it");
    const text = buildVolatileText({
      ledger,
      date: "2026-01-01",
      gitBranch: "main",
      repoMapBlock: "## Map\nx",
    });
    expect(text).toContain("Date: 2026-01-01");
    expect(text).toContain("Git branch: main");
    expect(text).toContain("ship it");
    expect(text).toContain("## Map");
  });
});

describe("stale reads (UX3-B2)", () => {
  it("masks a read superseded by a later edit of the same path", () => {
    const msgs = [
      ...turn(1, "read_file", "src/a.ts"),
      ...turn(2, "read_file", "src/b.ts"),
      ...turn(3, "edit_file", "src/a.ts"),
    ];
    const sup = findSupersededReads(msgs);
    expect([...sup.keys()]).toEqual(["c1"]);
    expect(sup.get("c1")).toContain("src/a.ts was changed by edit_file");
  });

  it("a read after the edit is fresh", () => {
    const msgs = [...turn(1, "edit_file", "src/a.ts"), ...turn(2, "read_file", "src/a.ts")];
    expect(findSupersededReads(msgs).size).toBe(0);
  });
});

describe("buildRequestContext (UX3-B2)", () => {
  const ledger = createEmptyTaskLedger("obj");
  const mk = (messages: CanonicalMessage[], maskState: MaskState, effectiveTokens = 100_000) =>
    buildRequestContext({
      staticSystemText: "STATIC",
      messages,
      toolsJson: "[]",
      maskState,
      effectiveTokens,
      ledger,
      date: "2026-01-01",
    });

  it("returns static-only system parts and puts the volatile block last", () => {
    const r = mk(history(2), new MaskState());
    expect(r.system).toEqual([{ text: "STATIC", cacheHint: true }]);
    const last = r.messages.at(-1)?.content.at(-1);
    expect(last?.type === "text" && last.text.includes("Date: 2026-01-01")).toBe(true);
    expect(r.needsCompaction).toBe(false);
  });

  it("masks nothing below the trigger, and the masks it makes stay identical later", () => {
    const state = new MaskState();
    const small = mk(history(8), state, 1_000_000);
    expect(small.newlyMasked).toBe(0);

    // Tiny window: over the trigger, so old results are masked.
    const first = mk(history(80), state, 12_000);
    expect(first.newlyMasked).toBeGreaterThan(0);
    const frozen = JSON.stringify(first.maskedMessages.slice(0, 30));

    // Later request, roomy window, more history: the earlier masks do not move.
    const second = mk(
      [...history(80), ...history(2).map((m) => ({ ...m, id: `x${m.id}` }))],
      state,
      1_000_000,
    );
    expect(JSON.stringify(second.maskedMessages.slice(0, 30))).toBe(frozen);
  });

  it("flags compaction when over T1", () => {
    const r = mk(history(40), new MaskState(), 6_000);
    expect(r.needsCompaction).toBe(true);
  });
});

describe("cache stats (UX3-B2)", () => {
  it("computes a hit rate", () => {
    expect(
      cacheStats({ inputTokens: 100, cacheReadTokens: 800, cacheWriteTokens: 100 }).hitRate,
    ).toBe(0.8);
    expect(cacheStats({ inputTokens: 0 }).hitRate).toBeNull();
  });

  it("flags an unexpected miss but not an expected rebuild", () => {
    const usage = { inputTokens: 9000, cacheReadTokens: 100 };
    expect(cacheStats(usage, { previousPrefixTokens: 8000 }).unexpectedMiss).toBe(true);
    expect(
      cacheStats(usage, { previousPrefixTokens: 8000, expectedRebuild: true }).unexpectedMiss,
    ).toBe(false);
    expect(cacheStats(usage, { previousPrefixTokens: 500 }).unexpectedMiss).toBe(false);
  });
});
