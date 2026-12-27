import type { RylowEvent } from "@rylow/protocol";
import {
  contextStyle,
  createComposerState,
  formatCost,
  type RenderCtx,
  rylowDarkTheme,
  statusLineComponent,
} from "@rylow/tui";
import { describe, expect, it } from "vitest";
import { isLocalServerDown } from "../src/interactive/errors.js";
import { reduceEvent } from "../src/interactive/reducer.js";
import type { InteractiveState } from "../src/interactive/types.js";
import { QuotaTracker } from "../src/runtime/quota.js";

const rctx = (width = 100): RenderCtx => ({
  width,
  rows: 24,
  theme: rylowDarkTheme,
  caps: {
    synchronizedOutput: false,
    kittyKeyboard: false,
    bracketedPaste: false,
    hyperlinks: false,
    colorDepth: 0,
    unicode: "full",
  },
});

const ev = (type: string, data: unknown) => ({ type, data }) as unknown as RylowEvent;
const row = (width: number, props: object) =>
  statusLineComponent
    .render({ model: "openrouter/x:free", mode: "ask", ...props } as never, rctx(width))[0]
    ?.map((s) => s.text)
    .join("") ?? "";

function makeState(model = "mock/echo"): InteractiveState {
  return {
    workspaceRoot: "/w",
    sessionId: "s",
    session: {} as InteractiveState["session"],
    model,
    mode: "ask",
    isRunning: true,
    queuedPrompts: [],
    shouldQuit: false,
    committedLines: [],
    activeToolCards: new Map(),
    currentAssistantStreaming: "",
    composer: createComposerState(),
    approvalPrompt: null,
    status: { model, mode: "ask" } as InteractiveState["status"],
    costUsd: 0,
    totalTokens: 0,
  };
}

describe("retry status reaches the app (UX2-P04)", () => {
  it("provider.retry sets the working-row label and the countdown data", () => {
    const s = makeState();
    s.now = () => 1000;
    reduceEvent(
      s,
      ev("provider.retry", {
        attempt: 1,
        maxAttempts: 5,
        delayMs: 4000,
        reason: "rate_limited",
        provider: "groq",
        label: "Retrying in 4s (rate limited)",
      }),
      rctx(),
    );
    expect(s.lifecycleStatus).toBe("Retrying in 4s (rate limited)");
    expect(s.retry).toEqual({
      attempt: 1,
      maxAttempts: 5,
      delayMs: 4000,
      reason: "rate_limited",
      label: "Retrying in 4s (rate limited)",
      startedAt: 1000,
    });
    // Nothing is added to scrollback: it is a live status, not a log line.
    expect(s.committedLines).toHaveLength(0);
  });

  it("a retry after text streamed drops the unfinished text and notes the restart once", () => {
    const s = makeState();
    s.currentAssistantStreaming = "Half of the first attempt";
    s.streamHeaderCommitted = true;
    reduceEvent(
      s,
      ev("provider.retry", {
        attempt: 1,
        maxAttempts: 2,
        delayMs: 1000,
        reason: "network",
        label: "Retrying in 1s (connection dropped)",
      }),
      rctx(),
    );
    expect(s.currentAssistantStreaming).toBe("");
    expect(s.streamHeaderCommitted).toBe(false);
    const text = s.committedLines.map((l) => l.map((x) => x.text).join("")).join("\n");
    expect(text).toContain("answer restarts below");
    expect(text).not.toContain("Half of the first attempt");
  });

  it("a refused local connection asks the detector to look again", () => {
    const s = makeState("ollama/qwen3:8b");
    let refused = 0;
    s.localDetector = { noteRefused: async () => void refused++ } as never;
    reduceEvent(
      s,
      ev("error.raised", {
        error: {
          code: "PROVIDER_RETRYABLE",
          class: "provider",
          retryable: true,
          audience: "user",
          userMessage: "fetch failed",
          cause: { message: "connect ECONNREFUSED 127.0.0.1:11434" },
        },
      }),
      rctx(),
    );
    expect(refused).toBe(1);
    expect(isLocalServerDown(new Error("connect ECONNREFUSED"), { model: "ollama/x" })).toBe(true);
    expect(isLocalServerDown(new Error("connect ECONNREFUSED"), { model: "openai/x" })).toBe(false);
  });

  it("the free badge now follows provider data, not the spelling of the id", () => {
    const s = makeState("openrouter/vendor/carefree-pro");
    reduceEvent(s, ev("usage.recorded", { inputTokens: 10, costUsd: 0 }), rctx());
    expect(s.status.isFree).toBe(false);
    s.model = "openrouter/qwen/qwen3-coder:free";
    reduceEvent(s, ev("usage.recorded", { inputTokens: 10, costUsd: 0 }), rctx());
    expect(s.status.isFree).toBe(true);
    reduceEvent(
      s,
      ev("model.switched", { previousModel: "x", newModel: "lmstudio/anything" }),
      rctx(),
    );
    expect(s.status.isFree).toBe(true);
    reduceEvent(
      s,
      ev("model.switched", { previousModel: "x", newModel: "groq/openai/gpt-oss-120b" }),
      rctx(),
    );
    expect(s.status.isFree).toBe(true);
    reduceEvent(
      s,
      ev("model.switched", { previousModel: "x", newModel: "openai/gpt-6.2-sol" }),
      rctx(),
    );
    expect(s.status.isFree).toBe(false);
  });
});

describe("status line data (UX2-P08)", () => {
  it("ctx turns yellow at 70% and red at 90%", () => {
    expect(contextStyle(69)).toBe("status.segment.ctx.ok");
    expect(contextStyle(70)).toBe("status.segment.ctx.warn");
    expect(contextStyle(89)).toBe("status.segment.ctx.warn");
    expect(contextStyle(90)).toBe("status.segment.ctx.crit");
  });

  it("shows free, quota and ctx; drops the quota before the cost on a narrow line", () => {
    const wide = row(100, { contextPercent: 42, isFree: true, quota: "$4.50 left" });
    expect(wide).toContain("42% ctx");
    expect(wide).toContain("free");
    expect(wide).toContain("$4.50 left");
    const priced = row(100, { contextPercent: 42, costUsd: 1.23, quota: "$4.50 left" });
    expect(priced).toContain("$1.23");
    expect(priced).toContain("$4.50 left");
    const narrow = row(44, { contextPercent: 42, costUsd: 1.23, quota: "$4.50 left" });
    expect(narrow).not.toContain("left");
    expect(narrow).toContain("$1.23");
    expect(formatCost({ costUsd: 0.004 })).toBeUndefined();
  });
});

describe("free quota tracker (UX2-P08)", () => {
  const keyed = {
    resolve: async () => ({ value: "sk-or-v1-test" }),
  } as never;

  function tracker(model: () => string, now: () => number, fetchFn: typeof fetch) {
    const seen: Array<string | undefined> = [];
    const t = new QuotaTracker({
      getModel: model,
      onUpdate: (x) => seen.push(x),
      fetchFn,
      credentialManager: keyed,
      now,
      minIntervalMs: 5000,
    });
    return { t, seen };
  }

  it("asks OpenRouter once per burst and shows only what the API returned", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return new Response(
        JSON.stringify({ data: { is_free_tier: false, usage: 1, limit: 5, limit_remaining: 4 } }),
      );
    }) as unknown as typeof fetch;
    let clock = 0;
    const { t, seen } = tracker(
      () => "openrouter/x:free",
      () => clock,
      fetchFn,
    );
    await Promise.all([t.refresh(), t.refresh(), t.refresh()]);
    expect(calls).toBe(1);
    expect(t.current()).toBe("$4.00 left");
    // The status line re-renders many times; nothing is fetched for that.
    await t.refresh();
    expect(calls).toBe(1);
    clock = 6000; // next turn
    await t.refresh();
    expect(calls).toBe(2);
    expect(seen).toEqual(["$4.00 left"]);
  });

  it("shows nothing for a key with no cap, and nothing for other providers", async () => {
    let calls = 0;
    const noCap = (async () => {
      calls++;
      return new Response(JSON.stringify({ data: { is_free_tier: true, usage: 0 } }));
    }) as unknown as typeof fetch;
    const a = tracker(
      () => "openrouter/x:free",
      () => 0,
      noCap,
    );
    await a.t.refresh();
    expect(a.t.current()).toBeUndefined();
    const b = tracker(
      () => "openai/gpt-6.2-sol",
      () => 0,
      noCap,
    );
    const before = calls;
    await b.t.refresh();
    expect(calls).toBe(before);
  });

  it("keeps the last number when a lookup fails, and clears it when the model leaves OpenRouter", async () => {
    let ok = true;
    const fetchFn = (async () => {
      if (!ok) throw new TypeError("offline");
      return new Response(JSON.stringify({ data: { limit: 5, limit_remaining: 2 } }));
    }) as unknown as typeof fetch;
    let clock = 0;
    let model = "openrouter/x:free";
    const { t, seen } = tracker(
      () => model,
      () => clock,
      fetchFn,
    );
    await t.refresh();
    expect(t.current()).toBe("$2.00 left");
    ok = false;
    clock = 10_000;
    await t.refresh();
    expect(t.current()).toBe("$2.00 left");
    model = "ollama/qwen3:8b";
    await t.refresh();
    expect(t.current()).toBeUndefined();
    expect(seen).toEqual(["$2.00 left", undefined]);
  });
});
