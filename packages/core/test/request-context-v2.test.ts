import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import {
  type CanonicalMessage,
  createEmptyTaskLedger,
  generateEventId,
  type RylowEvent,
} from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildRequestContext,
  capToolResultTokens,
  MaskState,
  repoMapTokenBudget,
  restoreMaskState,
  sessionFilePaths,
} from "../src/context/request-context.js";
import { runAgent } from "../src/loop/agent-runner.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";

const result = (id: string, content: string, artifactId?: string): CanonicalMessage => ({
  id: `m_${id}`,
  role: "tool",
  content: [
    {
      type: "tool_result",
      toolCallId: id,
      name: "shell",
      content,
      ok: true,
      ...(artifactId ? { artifactId } : {}),
    },
  ],
});
const text = (m: CanonicalMessage | undefined) => {
  const b = m?.content[0];
  return b?.type === "tool_result" && typeof b.content === "string" ? b.content : "";
};

describe("tool result cap (UX3-B2)", () => {
  const big = `START\n${"line of output here\n".repeat(5000)}END`;

  it("cuts only results above the cap, keeps head and tail, names the artifact", () => {
    const msgs = [result("a", "small"), result("b", big, "art_9")];
    const out = capToolResultTokens(msgs, 2000);
    expect(out[0]).toBe(msgs[0]);
    const cut = text(out[1]);
    expect(cut.startsWith("START")).toBe(true);
    expect(cut.endsWith("END")).toBe(true);
    expect(cut).toContain("read_artifact id=art_9");
    expect(cut.length).toBeLessThan(big.length / 5);
    expect(text(msgs[1])).toBe(big);
  });

  it("is deterministic and a no-op below the cap", () => {
    const msgs = [result("b", big)];
    expect(text(capToolResultTokens(msgs, 2000)[0])).toBe(text(capToolResultTokens(msgs, 2000)[0]));
    expect(capToolResultTokens([result("s", "tiny")], 8000)).toHaveLength(1);
    const same = [result("s", "tiny")];
    expect(capToolResultTokens(same, 8000)).toBe(same);
  });

  it("buildRequestContext applies the cap", () => {
    const rc = buildRequestContext({
      staticSystemText: "S",
      messages: [result("b", big)],
      toolsJson: "[]",
      maskState: new MaskState(),
      effectiveTokens: 1_000_000,
      ledger: createEmptyTaskLedger("o"),
      maxResultTokens: 2000,
    });
    expect(text(rc.maskedMessages[0])).toContain("tokens omitted");
  });
});

describe("repo map personalization helpers (UX3-B2)", () => {
  it("budget: 1k, x4 with no files, never above 8% of the window", () => {
    expect(repoMapTokenBudget(100_000, true)).toBe(1000);
    expect(repoMapTokenBudget(100_000, false)).toBe(4000);
    expect(repoMapTokenBudget(30_000, false)).toBe(2400);
    expect(repoMapTokenBudget(1_000_000, false)).toBe(4000);
  });

  it("collects files touched by tool calls and the ledger", () => {
    const ledger = createEmptyTaskLedger("o");
    ledger.filesChanged = [
      { path: "src/b.ts", ops: ["edit"], lastEvent: "e", checkpoint: "c" } as never,
    ];
    const msgs: CanonicalMessage[] = [
      {
        role: "assistant",
        content: [{ type: "tool_call", id: "1", name: "read_file", args: { path: "./src/a.ts" } }],
      },
    ];
    expect(sessionFilePaths(msgs, ledger).sort()).toEqual(["src/a.ts", "src/b.ts"]);
  });
});

describe("mask persistence (UX3-B2)", () => {
  it("restores masks from context.masks events, first stub wins", () => {
    const ev = (masks: Record<string, string>): RylowEvent =>
      ({
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: "s",
        agent: "main",
        type: "context.masks",
        data: { masks },
      }) as RylowEvent;
    const state = new MaskState();
    restoreMaskState([ev({ a: "⟦one⟧" }), ev({ a: "⟦two⟧", b: "⟦b⟧" })], state);
    expect(state.toJSON()).toEqual({ a: "⟦one⟧", b: "⟦b⟧" });
    // Already populated: restore is a no-op.
    restoreMaskState([ev({ c: "x" })], state);
    expect(state.size).toBe(2);
  });

  it("reports only the new masks as the delta to persist", () => {
    const state = new MaskState();
    expect(state.remember(new Map([["a", "x"]]))).toEqual({ a: "x" });
    expect(
      state.remember(
        new Map([
          ["a", "y"],
          ["b", "z"],
        ]),
      ),
    ).toEqual({ b: "z" });
  });
});

describe("runner: usage cache fields, volatile tail and repo map hints (UX3-B2)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-rc2-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("records cacheHitRate on usage.recorded and asks the repo map for hints", async () => {
    const requests: NormalizedRequest[] = [];
    const client: ModelClient = {
      async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
        requests.push(req);
        yield { type: "start", model: req.model.id } as StreamEvent;
        yield {
          type: "usage",
          usage: { inputTokens: 100, outputTokens: 5, cacheReadTokens: 900, cacheWriteTokens: 0 },
        } as StreamEvent;
        yield {
          type: "end",
          stopReason: "end_turn",
          message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
        } as StreamEvent;
      },
    } as ModelClient;
    const hints: unknown[] = [];
    const session = await SessionStore.create({ projectRoot: dir, baseDir: dir });
    await runAgent(
      { prompt: "refactor the parser module", projectRoot: dir, session, model: "mock/model" },
      {
        modelClient: client,
        toolRegistry: new ToolRegistry(),
        repoMap: async (h) => {
          hints.push(h);
          return "src/a.ts\n  function a()";
        },
      },
    );
    const usage = session.getEvents().find((e) => e.type === "usage.recorded");
    expect(usage?.type === "usage.recorded" && usage.data.cacheHitRate).toBeCloseTo(0.9);
    expect(hints[0]).toMatchObject({ query: "refactor the parser module", workingSet: [] });
    expect((hints[0] as { maxTokens: number }).maxTokens).toBeGreaterThan(1000);
    await session.close();
  });
});
