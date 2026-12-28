import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import type { RylowEvent } from "@rylow/protocol";
import { createComposerState, type RenderCtx, rylowDarkTheme } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { buildFrame, lifecycleLine, reduceEvent } from "../src/interactive/reducer.js";
import type { InteractiveState } from "../src/interactive/types.js";
import { createMockIo } from "./helpers/app-harness.js";

const ctrlC = {
  type: "key",
  key: "char",
  text: "c",
  ctrl: true,
  alt: false,
  shift: false,
  meta: false,
  kind: "press",
} as const;

/** A model that answers only after the test lets it. */
class GateClient implements ModelClient {
  release!: () => void;
  private readonly gate = new Promise<void>((resolve) => {
    this.release = resolve;
  });
  async *stream(req: NormalizedRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    yield { type: "start", model: req.model.id };
    await new Promise<void>((resolve, reject) => {
      this.gate.then(resolve);
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
    yield { type: "text.delta", text: "Done." };
    yield {
      type: "end",
      stopReason: "end_turn",
      message: { role: "assistant", content: [{ type: "text", text: "Done." }] },
    };
  }
}

const text = (lines: { text: string }[][]) =>
  lines.map((l) => l.map((s) => s.text).join("")).join("\n");

// The one animation clock (UX2-M01) is a setTimeout chain on performance.now().
describe("animation ticker (P12-T05)", () => {
  let tmpDir: string;
  let home: string;
  let app: InteractiveApp | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-tick-"));
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-tick-home-"));
    vi.stubEnv("RYLOW_HOME", home);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  });

  afterEach(async () => {
    app?.exit(0);
    app = undefined;
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    await fs.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  async function makeApp(opts: { plain?: boolean; settings?: object } = {}) {
    if (opts.settings)
      await fs.writeFile(path.join(home, "settings.json"), JSON.stringify(opts.settings));
    const client = new GateClient();
    const { io } = createMockIo();
    // A live TTY: the TUI renderer (and its animation) is used, not plain output.
    Object.assign(io.stdout, { isTTY: true });
    app = new InteractiveApp({
      workspaceRoot: tmpDir,
      modelClient: client,
      model: "mock/echo",
      trusted: true,
      mode: "ask",
      io,
      plain: opts.plain ?? false,
      // Deterministic glyphs on every OS: ASCII draws the 130 ms line spinner.
      ascii: true,
      processEvents: new (await import("node:events")).EventEmitter(),
    });
    await app.init();
    const ctx = () => (app as unknown as { renderCtx: RenderCtx }).renderCtx;
    return { app, client, ctx };
  }

  async function settled(turn: Promise<void>): Promise<void> {
    // The turn finishes through real async work (fs, microtasks); timers stay fake.
    await vi.waitFor(async () => {
      await Promise.race([turn, new Promise((r) => setImmediate(r))]);
      expect(app?.getState().isRunning).toBe(false);
    });
  }

  it("an interval exists only while a turn runs, and none are left after exit", async () => {
    const { app: a, client } = await makeApp();
    const before = vi.getTimerCount();
    const clock = (a as unknown as { motion: { clock: { armed: boolean } } }).motion.clock;
    expect(clock.armed).toBe(false);
    const turn = a.runTurn("hello");
    expect(clock.armed).toBe(true);
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1);
    expect(a.getState().isRunning).toBe(true);

    // ASCII mode (set above), so the spinner is the 130 ms line spinner.
    vi.advanceTimersByTime(130 * 3);
    expect(a.getState().tick).toBe(3);

    client.release();
    await settled(turn);
    expect(clock.armed).toBe(false);
    expect(vi.getTimerCount()).toBeLessThanOrEqual(before);

    // A second turn starts it again and stops it again.
    expect(a.getState().isRunning).toBe(false);
    a.exit(0);
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0));
  });

  it("exit during a running turn stops the ticker", async () => {
    const { app: a } = await makeApp();
    const before = vi.getTimerCount();
    void a.runTurn("hello").catch(() => undefined);
    expect(vi.getTimerCount()).toBe(before + 1);
    a.exit(0);
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(0));
  });

  it("the spinner on the lifecycle line follows the tick, with an injected clock for the timer", async () => {
    const clock = { t: 1_000 };
    const { app: a, ctx } = await makeApp();
    (a as unknown as { options: { clock?: () => number } }).options.clock = () => clock.t;
    a.getState().now = () => clock.t;
    void a.runTurn("hello").catch(() => undefined);
    const frameText = () => text(buildFrame(a.getState(), ctx()).live);
    expect(frameText()).toMatch(/| Thinking… 0s · esc to interrupt/);
    vi.advanceTimersByTime(260);
    clock.t += 12_000;
    expect(frameText()).toMatch(/- Thinking… 12s [·-] esc to interrupt/);
  });

  it("plain mode starts no ticker and the spinner never moves", async () => {
    const { app: a, ctx } = await makeApp({ plain: true });
    const before = vi.getTimerCount();
    void a.runTurn("hello").catch(() => undefined);
    expect(vi.getTimerCount()).toBe(before);
    expect(ctx().reducedMotion).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(a.getState().tick ?? 0).toBe(0);
    // Plain output: no animation at all, not even a glyph.
    const frame = text(buildFrame(a.getState(), ctx()).live);
    expect(frame).toContain("Thinking…");
    expect(frame).not.toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏✻|]s+Thinking/);
  });

  it("ui.reducedMotion keeps a still spinner and a 1 Hz timer (no spinner clock)", async () => {
    const { app: a, ctx } = await makeApp({ settings: { ui: { reducedMotion: true } } });
    const before = vi.getTimerCount();
    void a.runTurn("hello").catch(() => undefined);
    const motion = (a as unknown as { motion: { clock: { has(id: string): boolean } } }).motion;
    expect(motion.clock.has("working")).toBe(false);
    expect(motion.clock.has("elapsed")).toBe(true);
    expect(vi.getTimerCount()).toBe(before + 1);
    vi.advanceTimersByTime(3000);
    expect(a.getState().tick ?? 0).toBe(0);
    const first = text(buildFrame(a.getState(), ctx()).live);
    expect(first).toContain("Thinking…");
    expect(first).not.toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);
  });

  it("the Ctrl+C exit hint is a transient notice, not scrollback", async () => {
    // This test also fakes setTimeout, for the notice expiry timer.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const { app: a, ctx } = await makeApp();
    const clock = { t: 0 };
    a.getState().now = () => clock.t;
    (a as unknown as { options: { clock?: () => number } }).options.clock = () => clock.t;
    a.handleInput(ctrlC);
    expect(text(a.getState().committedLines)).not.toContain("Ctrl+C again");
    expect(text(buildFrame(a.getState(), ctx()).live)).toContain("Press Ctrl+C again to exit");
    // It expires on its own.
    clock.t = 2_500;
    vi.advanceTimersByTime(2_000);
    expect(a.getState().notice).toBeUndefined();
    expect(text(buildFrame(a.getState(), ctx()).live)).not.toContain("Ctrl+C again");
    // Any other key dismisses it too.
    clock.t = 3_000;
    a.handleInput(ctrlC);
    expect(a.getState().notice).toBeDefined();
    a.handleInput({ ...ctrlC, text: "x", ctrl: false });
    expect(a.getState().notice).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Lifecycle line and reasoning in the reducer (pure)
// ---------------------------------------------------------------------------

const rctx: RenderCtx = {
  width: 80,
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
  tick: 2,
};

function makeState(clock: { t: number }): InteractiveState {
  return {
    workspaceRoot: "/w",
    sessionId: "s",
    session: {} as InteractiveState["session"],
    model: "mock/echo",
    mode: "ask",
    isRunning: true,
    now: () => clock.t,
    turnStartedAt: 0,
    queuedPrompts: [],
    shouldQuit: false,
    committedLines: [],
    activeToolCards: new Map(),
    currentAssistantStreaming: "",
    composer: createComposerState(),
    approvalPrompt: null,
    status: { model: "mock/echo", mode: "ask" } as InteractiveState["status"],
    costUsd: 0,
    totalTokens: 0,
  };
}

const ev = (type: string, data: unknown) => ({ type, data }) as unknown as RylowEvent;
const line = (s: InteractiveState, now: number) => {
  const l = lifecycleLine(s, rctx, now);
  return l ? l.map((x) => x.text).join("") : undefined;
};

describe("lifecycle line (P12-T05)", () => {
  it("says Thinking, Reasoning, Running N tools, and Interrupting", () => {
    const clock = { t: 0 };
    const s = makeState(clock);
    expect(line(s, 12_000)).toBe("  ✶ Thinking… 12s · esc to interrupt");

    reduceEvent(s, ev("reasoning.delta", { reasoningDelta: "hmm" }), rctx);
    expect(line(s, 12_000)).toContain("Thinking…");

    reduceEvent(s, ev("tool.proposed", { callId: "a", name: "shell", args: {}, risk: "R2" }), rctx);
    reduceEvent(s, ev("tool.proposed", { callId: "b", name: "grep", args: {}, risk: "R0" }), rctx);
    expect(line(s, 65_000)).toBe("  ✶ Running 2 tools… 1m 05s · esc to interrupt");
    s.activeToolCards.delete("b");
    // One tool: named by what it does (this one has no command to show).
    expect(line(s, 1_000)).toContain("Running…");

    // Interrupting stays visible even while tool cards are open and text streams.
    s.interrupting = true;
    s.currentAssistantStreaming = "partial text";
    expect(line(s, 1_000)).toBe("  ✶ Interrupting… 1s");
  });

  it("is quiet when idle, says Working while text streams, and Waiting for approval while a card asks", () => {
    const s = makeState({ t: 0 });
    s.isRunning = false;
    expect(line(s, 1000)).toBeUndefined();
    s.isRunning = true;
    s.currentAssistantStreaming = "streaming";
    expect(line(s, 1000)).toContain("Working…");
    s.currentAssistantStreaming = "";
    s.approvalPrompt = {
      callId: "c",
      name: "shell",
      args: {},
      risk: "R2",
      resolve: () => undefined,
    };
    expect(line(s, 1000)).toContain("⏸ Waiting for approval");
  });

  it("a retry counts down live as the row's only timer (UX5-S03)", () => {
    const clock = { t: 0 };
    const s = makeState(clock);
    clock.t = 10_000;
    reduceEvent(
      s,
      ev("provider.retry", {
        attempt: 1,
        maxAttempts: 5,
        delayMs: 4000,
        reason: "rate_limited",
        label: "Retrying in 4s (rate limited)",
      }),
      rctx,
    );
    expect(line(s, 10_000)).toBe("  ✶ Retrying in 4s (rate limited)… · esc to interrupt");
    expect(line(s, 11_200)).toBe("  ✶ Retrying in 3s (rate limited)… · esc to interrupt");
    expect(line(s, 14_100)).toBe("  ✶ Retrying (rate limited)… · esc to interrupt");
    // The next event clears the status; the elapsed timer comes back.
    reduceEvent(s, ev("reasoning.delta", { reasoningDelta: "hmm" }), rctx);
    expect(line(s, 15_000)).toMatch(/\d+s · esc to interrupt$/);
  });

  it("sits above the status line and shows no '[streaming...]' tag", () => {
    const s = makeState({ t: 0 });
    const live = buildFrame(s, rctx).live.map((l) => l.map((x) => x.text).join(""));
    expect(live.findIndex((l) => l.includes("Thinking…"))).toBeGreaterThanOrEqual(0);
    s.currentAssistantStreaming = "partial";
    expect(text(buildFrame(s, rctx).live)).not.toContain("[streaming");
  });
});

describe("reasoning display (P12-T05)", () => {
  function think(mode: "collapsed" | "full" | "hidden") {
    const clock = { t: 100_000 };
    const s = makeState(clock);
    s.showReasoning = mode;
    reduceEvent(s, ev("reasoning.delta", { reasoningDelta: "Check the " }), rctx);
    clock.t += 8_000;
    reduceEvent(s, ev("reasoning.delta", { reasoningDelta: "auth flow first." }), rctx);
    reduceEvent(s, ev("reasoning.message", { text: "Check the auth flow first." }), rctx);
    reduceEvent(
      s,
      ev("assistant.message", { content: [{ type: "text", text: "Here is the answer." }] }),
      rctx,
    );
    return text(s.committedLines);
  }

  it("collapsed: one muted line 'Thought for 8s' after the message", () => {
    const out = think("collapsed");
    expect(out.indexOf("Here is the answer.")).toBeGreaterThanOrEqual(0);
    expect(out).toContain("▸ Thought for 8s");
    expect(out.indexOf("▸ Thought for 8s")).toBeGreaterThan(out.indexOf("Here is the answer."));
    expect(out).not.toContain("auth flow");
  });

  it("full: the reasoning text in a box; hidden: nothing", () => {
    const full = think("full");
    expect(full).toContain("Thinking 8s");
    expect(full).toContain("Check the auth flow first.");
    const hidden = think("hidden");
    expect(hidden).not.toContain("Thought");
    expect(hidden).not.toContain("auth flow");
  });

  it("a turn with no reasoning commits no reasoning line, and state resets after a message", () => {
    const s = makeState({ t: 0 });
    reduceEvent(s, ev("assistant.message", { content: [{ type: "text", text: "Hi" }] }), rctx);
    expect(text(s.committedLines)).not.toContain("Thought");
    reduceEvent(s, ev("reasoning.delta", { reasoningDelta: "x" }), rctx);
    reduceEvent(s, ev("assistant.message", { content: [{ type: "text", text: "Hi" }] }), rctx);
    expect(s.reasoning).toBeUndefined();
  });
});
