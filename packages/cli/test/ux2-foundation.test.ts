import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import type { RylowEvent } from "@rylow/protocol";
import {
  blockOfLine,
  createComposerState,
  type Line,
  PiTuiRenderer,
  type RenderCtx,
  rylowDarkTheme,
} from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVirtualTerm, ttyCaps } from "../../tui/test/helpers/virtual-term.js";
import { InteractiveApp } from "../src/interactive/app.js";
import { commitBlock } from "../src/interactive/blocks.js";
import {
  buildFrame,
  lifecycleLine,
  reduceEvent,
  toggleToolOutput,
} from "../src/interactive/reducer.js";
import type { ActiveToolCard, InteractiveState } from "../src/interactive/types.js";
import { welcomeBox } from "../src/interactive/welcome.js";

const ctx: RenderCtx = {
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
  } as RenderCtx["caps"],
};

function makeState(now = { t: 0 }): InteractiveState {
  return {
    workspaceRoot: "/w",
    sessionId: "s",
    session: {} as InteractiveState["session"],
    model: "mock/echo",
    mode: "ask",
    isRunning: true,
    now: () => now.t,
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
const text = (lines: { text: string }[][]) =>
  lines.map((l) => l.map((s) => s.text).join("")).join("\n");

describe("history blocks from the reducer (UX2-F01)", () => {
  it("user messages, assistant text, tool cards and notices are blocks, not loose lines", () => {
    const s = makeState();
    reduceEvent(s, ev("user.message", { text: "hello there" }), ctx);
    reduceEvent(
      s,
      ev("assistant.message", { content: [{ type: "text", text: "Hi **you**." }] }),
      ctx,
    );
    reduceEvent(
      s,
      ev("tool.proposed", { callId: "c", name: "read_file", args: { path: "a.ts" }, risk: "R0" }),
      ctx,
    );
    reduceEvent(s, ev("tool.started", { callId: "c" }), ctx);
    reduceEvent(
      s,
      ev("tool.completed", { callId: "c", content: [{ type: "text", text: "ok" }] }),
      ctx,
    );
    reduceEvent(s, ev("context.compacted", { tier: "T1", beforeTokens: 9, afterTokens: 3 }), ctx);
    const kinds = new Set(
      s.committedLines
        .map((l) => blockOfLine(l)?.kind)
        .filter((k): k is NonNullable<typeof k> => !!k),
    );
    expect([...kinds].sort()).toEqual(["assistant", "notice", "tool", "user"]);
  });

  it("a block pushed next to plain lines keeps its place, and plain lines still work", () => {
    const s = makeState();
    s.committedLines.push([{ text: "plain before" }]);
    commitBlock(s, "command", () => [[{ text: "block row" }]], ctx);
    s.committedLines.push([{ text: "plain after" }]);
    expect(text(s.committedLines)).toBe("plain before\nblock row\nplain after");
    expect(blockOfLine(s.committedLines[0] as Line)).toBeUndefined();
    expect(blockOfLine(s.committedLines[1] as Line)?.kind).toBe("command");
  });

  it("the welcome box is laid out again when the terminal narrows", async () => {
    const vt = createVirtualTerm(90, 14);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 90, rows: 14 });
    await r.start({ mode: "fullscreen" });
    const s = makeState();
    const options = {
      cwd: "~/projects/some/deeply/nested/workspace",
      branch: "main",
      hasModel: true,
    };
    commitBlock(s, "welcome", (at) => welcomeBox(options, at, false), { ...ctx, width: 90 });
    r.render({ committed: s.committedLines, live: [[{ text: "> " }]] });
    await vt.flush();
    const wide = vt.viewport().slice(0, 6).join("\n");
    expect(wide).toContain("╭");
    vt.out.columns = 40; // a real terminal reports its new size on stdout
    r.size.cols = 40;
    r.render({ committed: s.committedLines, live: [[{ text: "> " }]] });
    await vt.flush();
    const rows = vt
      .viewport()
      .slice(0, 8)
      .filter((l) => l.trim() !== "");
    const box = rows.filter((l) => /^[╭│╰]/.test(l));
    expect(box.length).toBeGreaterThanOrEqual(3);
    // Every box row is closed on the right and fits the narrower terminal: no broken wrap.
    for (const row of box) {
      expect(row.length).toBeLessThanOrEqual(39);
      expect(row).toMatch(/[╮│╯]$/);
    }
    await r.stop();
  });

  it("ctrl+o expands a tool output through its block and the renderer shows the new rows", async () => {
    const s = makeState();
    reduceEvent(
      s,
      ev("tool.proposed", { callId: "c", name: "shell", args: { command: "ls" }, risk: "R2" }),
      ctx,
    );
    reduceEvent(s, ev("tool.started", { callId: "c" }), ctx);
    const output = Array.from({ length: 12 }, (_, i) => `out-${i}`).join("\n");
    (s.activeToolCards.get("c") as ActiveToolCard).outputPreview = output;
    reduceEvent(
      s,
      ev("tool.completed", { callId: "c", content: [{ type: "text", text: "ok" }] }),
      ctx,
    );
    const vt = createVirtualTerm(60, 30);
    const r = new PiTuiRenderer(ttyCaps(), { stdout: vt.out, cols: 60, rows: 30 });
    await r.start({ mode: "fullscreen" });
    r.render({ committed: s.committedLines, live: [[{ text: "> " }]] });
    await vt.flush();
    expect(vt.viewport().join("\n")).not.toContain("out-0");
    expect(toggleToolOutput(s, ctx)).toBe(true);
    r.render({ committed: s.committedLines, live: [[{ text: "> " }]] });
    await vt.flush();
    expect(vt.viewport().join("\n")).toContain("out-0");
    await r.stop();
  });
});

describe("working row (UX2-F03)", () => {
  const clock = { t: 100_000 };
  const running = (over: Partial<InteractiveState> = {}): InteractiveState => ({
    ...makeState(clock),
    turnStartedAt: clock.t - 65_000,
    ...over,
  });
  const row = (s: InteractiveState, width = 100) => {
    const l = lifecycleLine(s, { ...ctx, width }, clock.t);
    return l ? l.map((x) => x.text).join("") : undefined;
  };

  it("is one line: glyph, label, timer, hint", () => {
    expect(row(running())).toBe("  ✻ Thinking… 1m 05s · esc to interrupt");
    expect(row(running({ turnStartedAt: clock.t - 9_000 }))).toBe(
      "  ✻ Thinking… 9s · esc to interrupt",
    );
    expect(row(running({ turnStartedAt: clock.t - 3_720_000 }))).toContain("1h 02m");
  });

  it("names what a tool is doing", () => {
    const s = running();
    reduceEvent(
      s,
      ev("tool.proposed", {
        callId: "r",
        name: "read_file",
        args: { path: "src/a.ts" },
        risk: "R0",
      }),
      ctx,
    );
    expect(row(s)).toContain("Reading src/a.ts…");
    s.activeToolCards.clear();
    reduceEvent(
      s,
      ev("tool.proposed", {
        callId: "x",
        name: "shell",
        args: { command: "npm test" },
        risk: "R2",
      }),
      ctx,
    );
    expect(row(s)).toContain("Running npm test…");
  });

  it("freezes the timer and says so while waiting for approval", () => {
    const s = running({ pauseStartedAt: clock.t - 20_000 });
    s.approvalPrompt = {
      callId: "c",
      name: "shell",
      args: {},
      risk: "R2",
      resolve: () => undefined,
    };
    // 65 s since the start, 20 s of them paused: 45 s of working time, frozen.
    expect(row(s)).toBe("  ⏸ Waiting for approval · 45s");
    clock.t += 30_000;
    expect(row(s)).toBe("  ⏸ Waiting for approval · 45s");
    clock.t -= 30_000;
  });

  it("drops the timer, then the hint, on a narrow terminal", () => {
    const s = running();
    expect(row(s, 40)).toBe("  ✻ Thinking… 1m 05s · esc to interrupt");
    expect(row(s, 36)).toBe("  ✻ Thinking… · esc to interrupt");
    expect(row(s, 28)).toBe("  ✻ Thinking…");
  });

  it("still ticks nothing in reduced motion: the glyph is static", () => {
    const s = running();
    const at = (tick: number) =>
      lifecycleLine(s, { ...ctx, reducedMotion: true, tick }, clock.t)?.[1]?.text;
    expect(at(0)).toBe(at(7));
  });

  it("the hint is said once: not in the composer nor the status line while running", () => {
    const s = running();
    const frame = text(buildFrame(s, { ...ctx, width: 100 }).live);
    expect(frame.match(/esc to interrupt/g)?.length).toBe(1);
    expect(frame).toContain("Enter to queue");
  });

  it("has no blank row between the composer box and the status line", () => {
    const s = makeState();
    s.isRunning = false;
    const live = buildFrame(s, { ...ctx, width: 100 }).live;
    const rows = live.map((l) => l.map((x) => x.text).join(""));
    const bottom = rows.findIndex((r) => r.startsWith("╰"));
    expect(bottom).toBeGreaterThan(0);
    expect(rows[bottom + 1]).toContain("shortcuts");
    expect(rows).toHaveLength(bottom + 2);
  });
});

/** A model that streams two paragraphs and a list, then waits to be interrupted. */
class SlowClient implements ModelClient {
  async *stream(req: NormalizedRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    yield { type: "start", model: req.model.id };
    const parts = [
      "First paragraph of the answer.\n\n",
      "Second paragraph keeps going.\n\n",
      "1. The comparison is exclusive.\n2. It should be inclusive.",
    ];
    for (const p of parts) {
      yield { type: "text.delta", text: p };
      await new Promise((r) => setTimeout(r, 15));
    }
    await new Promise<void>((resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
      setTimeout(resolve, 5000);
    });
  }
}

describe("interrupt keeps the partial text once (UX2-F04)", () => {
  let ws: string;
  let home: string;
  beforeEach(async () => {
    ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-ux2-"));
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-ux2-home-"));
    vi.stubEnv("RYLOW_HOME", home);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    await fs.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  it("no second bullet on the cut-off list, one dim Interrupted line", async () => {
    let stdout = "";
    const app = new InteractiveApp({
      workspaceRoot: ws,
      modelClient: new SlowClient(),
      model: "mock/echo",
      trusted: true,
      mode: "ask",
      io: {
        stdin: new EventEmitter() as never,
        stdout: {
          write: (d: string) => {
            stdout += d;
            return true;
          },
          columns: 80,
          rows: 24,
        } as never,
        env: { RYLOW_TEST_TTY: "1", NO_COLOR: "1" },
      },
      processEvents: new EventEmitter(),
    } as never);
    await app.init();
    const turn = app.runTurn("explain");
    await vi.waitFor(() => {
      expect(app.getState().currentAssistantStreaming).toContain("comparison");
    });
    app.handleInput({
      type: "key",
      key: "escape",
      ctrl: false,
      alt: false,
      shift: false,
      meta: false,
      kind: "press",
    } as never);
    await turn.catch(() => undefined);
    const out = text(app.getState().committedLines);
    expect(out.match(/●/g)?.length).toBe(1);
    expect(out).toContain("1. The comparison is exclusive.");
    expect(out.match(/Interrupted/g)?.length).toBe(1);
    expect(out).not.toContain("Interrupted by user");
    const last = app
      .getState()
      .committedLines.filter((l) => l.length > 0)
      .at(-1);
    expect(last?.[0]?.style).toBe("text.subtle");
    expect(stdout.length).toBeGreaterThan(0);
    await app.dispose();
  });
});
