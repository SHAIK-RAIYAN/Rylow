import {
  type CanonicalMessage,
  compactionSummarySchema,
  createEmptyTaskLedger,
  generateEventId,
} from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { buildT0Stub, compactToolResultsT0 } from "../src/context/compaction-t0.js";
import {
  buildDeterministicFallbackSummary,
  mergeEpochSummaries,
} from "../src/context/compaction-t1.js";
import { estimateMessageTokens, estimateTokens } from "../src/context/estimator.js";

const BIG = `${"export const data = 42;\n".repeat(60)}`;

function history(turns: number, tool = "read_file"): CanonicalMessage[] {
  const out: CanonicalMessage[] = [];
  for (let t = 1; t <= turns; t++) {
    out.push({ id: `u${t}`, role: "user", content: [{ type: "text", text: `turn ${t}` }] });
    out.push({
      id: `a${t}`,
      role: "assistant",
      content: [{ type: "tool_call", id: `c${t}`, name: tool, args: { path: `f${t}.ts` } }],
    });
    out.push({
      id: `t${t}`,
      role: "tool",
      content: [
        {
          type: "tool_result",
          toolCallId: `c${t}`,
          name: tool,
          content: `${BIG}// ${t}`,
          ok: true,
          ...(t === 1 ? { artifactId: "art_1" } : {}),
        },
      ],
    });
  }
  return out;
}

const text = (m: CanonicalMessage | undefined) => {
  const b = m?.content[0];
  return b?.type === "tool_result" && typeof b.content === "string" ? b.content : "";
};

describe("T0 masking v2 (UX3-B2)", () => {
  it("does not mutate its input and shares untouched messages", () => {
    const msgs = history(10);
    const before = JSON.stringify(msgs);
    const r = compactToolResultsT0(msgs);
    expect(JSON.stringify(msgs)).toBe(before);
    expect(r.messages[0]).toBe(msgs[0]);
    expect(text(r.messages[2])).toContain("elided");
  });

  it("names the artifact in the stub so the full output can be read back", () => {
    const r = compactToolResultsT0(history(10));
    expect(text(r.messages[2])).toContain("read_artifact id=art_1");
    expect(text(r.messages[5])).toContain("recall id=t2");
  });

  it("clips a huge error to its first line", () => {
    const stub = buildT0Stub(
      { name: "shell", ok: false, error: `boom first\n${"x".repeat(5000)}` },
      "evt_1",
      1500,
    );
    expect(stub).toContain("error: boom first");
    expect(stub.length).toBeLessThan(200);
  });

  it("protects the newest tool output tokens", () => {
    const r = compactToolResultsT0(history(10), { recentTurns: 1, protectRecentTokens: 1500 });
    const toolTexts = r.messages.filter((m) => m.role === "tool").map(text);
    expect(toolTexts[9]).not.toContain("elided");
    expect(toolTexts[0]).toContain("elided");
  });

  it("skips masking when it would free less than clearAtLeast, but keeps earlier masks identical", () => {
    const msgs = history(10);
    const none = compactToolResultsT0(msgs, { clearAtLeast: 1_000_000 });
    expect(none.elidedResults).toHaveLength(0);
    const first = compactToolResultsT0(msgs, { clearAtLeast: 100 });
    expect(first.elidedResults.length).toBeGreaterThan(0);
    // Next request: more history, a huge clearAtLeast, yet old masks stay byte-identical.
    const more = [...msgs, ...history(2).map((m) => ({ ...m, id: `n_${m.id}` }))];
    const second = compactToolResultsT0(more, {
      clearAtLeast: 1_000_000,
      alreadyMasked: first.stubs,
    });
    for (const [id, stub] of first.stubs) {
      const found = second.messages
        .flatMap((m) => m.content)
        .find((b) => b.type === "tool_result" && b.toolCallId === id);
      expect(found && found.type === "tool_result" ? found.content : "").toBe(stub);
    }
  });
});

describe("estimator v2 (UX3-B2)", () => {
  it("weights CJK text like estimateTokens does, not as ASCII", () => {
    const cjk = "日本語のテキスト".repeat(50);
    const msg: CanonicalMessage = { role: "user", content: [{ type: "text", text: cjk }] };
    expect(estimateMessageTokens(msg)).toBeGreaterThanOrEqual(estimateTokens(cjk));
    expect(estimateMessageTokens(msg)).toBeGreaterThan(Math.ceil(cjk.length / 3.6) * 1.5);
  });
});

describe("T1 summary honesty (UX3-B2)", () => {
  const span = {
    from: generateEventId(),
    to: generateEventId(),
    fromTurn: 1,
    toTurn: 2,
    turns: 2,
    tokensBefore: 100,
    eventIds: [],
  };

  it("deterministic fallback invents nothing and passes the schema even with free-text evidence", () => {
    const ledger = createEmptyTaskLedger("fix it");
    ledger.plan = [
      { id: "p1", title: "do thing", status: "done", evidence: ["tests green in CI"] },
    ];
    const s = buildDeterministicFallbackSummary({ span, ledger, events: [] });
    expect(s.decisions).toEqual([]);
    expect(s.userPreferencesStated).toEqual([]);
    expect(JSON.stringify(s)).not.toContain("Maintain architecture standards");
    expect(compactionSummarySchema.safeParse(s).success).toBe(true);
    expect(s.completed[0]?.refs).toEqual([span.from]);
  });

  it("an epoch merge never exceeds the currentState limit", () => {
    const ledger = createEmptyTaskLedger("x");
    const a = buildDeterministicFallbackSummary({ span, ledger, events: [] });
    const b = { ...a, currentState: "y".repeat(3000) };
    const merged = mergeEpochSummaries(a, b);
    expect(merged.currentState.length).toBeLessThanOrEqual(3000);
    expect(compactionSummarySchema.safeParse(merged).success).toBe(true);
  });
});
