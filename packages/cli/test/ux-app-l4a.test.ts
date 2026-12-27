import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { RylowEvent } from "@rylow/protocol";
import { createComposerState, lineWidth, type RenderCtx, rylowDarkTheme } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import {
  classifyInteractiveError,
  formatActionableError,
  formatNotice,
  formatStopReason,
} from "../src/interactive/errors.js";
import {
  getHelpAll,
  getHelpSummary,
  KEY_ROWS,
  shortcutsPanelRows,
} from "../src/interactive/help.js";
import {
  buildFrame,
  lastCommittableBreak,
  lifecycleLine,
  loopNoticeText,
  reduceEvent,
  toggleToolOutput,
} from "../src/interactive/reducer.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import type { InteractiveState } from "../src/interactive/types.js";
import { welcomeBox } from "../src/interactive/welcome.js";
import { createMockIo, ScriptedClient } from "./helpers/app-harness.js";

const text = (lines: { text: string }[][]) =>
  lines.map((l) => l.map((s) => s.text).join("")).join("\n");

const rctx = (width = 80, unicode: "full" | "ascii" = "full"): RenderCtx => ({
  width,
  rows: 24,
  theme: rylowDarkTheme,
  caps: {
    synchronizedOutput: false,
    kittyKeyboard: false,
    bracketedPaste: false,
    hyperlinks: false,
    colorDepth: 0,
    unicode,
  },
});

const key = (k: string, extra: Record<string, unknown> = {}) =>
  ({
    type: "key",
    key: k,
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    kind: "press",
    ...extra,
  }) as never;
const ch = (c: string, extra: Record<string, unknown> = {}) => key("char", { text: c, ...extra });
const ctrlC = ch("c", { ctrl: true });

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

const ev = (type: string, data: unknown) => ({ type, data }) as unknown as RylowEvent;

function makeState(clock = { t: 0 }): InteractiveState {
  return {
    workspaceRoot: "/w",
    sessionId: "s",
    session: {} as InteractiveState["session"],
    model: "mock/echo",
    mode: "ask",
    isRunning: true,
    now: () => clock.t,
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

describe("errors: real message plus one next step (UX-COPY-03/04, CLI-INTERACTIVE-17)", () => {
  it("shows plain copy for a known failure and never leaks the key", () => {
    const lines = formatActionableError(
      new Error("401 Unauthorized: key sk-proj-abcdefghijklmnopqrstuvwx is not valid"),
      { provider: "openai" },
    );
    const out = text(lines);
    expect(lines).toHaveLength(2);
    expect(out).toContain("✗ Invalid API key for OpenAI.");
    expect(out).not.toContain("sk-proj-abcdefghijklmnopqrstuvwx");
    expect(out).toContain("  ⎿ Run /connect openai");
  });

  it("classifies by structured code and class before looking at the message", () => {
    const err = {
      code: "PROVIDER_QUOTA",
      class: "provider",
      retryable: false,
      audience: "user",
      userMessage: "You have exceeded your balance",
    };
    expect(classifyInteractiveError(err).title).toBe("Out of credits");
    // A message that merely contains "network" or "balance" is not enough.
    expect(classifyInteractiveError(new Error("Neural network layer count balance")).title).toBe(
      "Error",
    );
    // Whole status codes only: 4011 is not a 401.
    expect(classifyInteractiveError(new Error("row 4011 failed")).title).toBe("Error");
    // A model-not-found code with a "401" in its text is still model-not-found.
    expect(
      classifyInteractiveError({
        code: "PROVIDER_MODEL_NOT_FOUND",
        class: "provider",
        userMessage: "model x (request 401abc) is gone",
      }).title,
    ).toBe("Model not found");
  });

  it("adds the classifier's hint as the next step when it has one", () => {
    const out = text(
      formatActionableError({
        code: "SOMETHING",
        class: "internal",
        userMessage: "Disk write failed",
        hint: "Free some disk space",
      }),
    );
    expect(out).toContain("✗ Disk write failed");
    expect(out).toContain("⎿ Free some disk space");
  });

  it("uses ASCII glyphs when asked and never draws a box", () => {
    const out = text(formatActionableError(new Error("boom"), { ascii: true }));
    expect(out.startsWith("x boom")).toBe(true);
    expect(out).toContain("  L ");
    expect(out).not.toMatch(/[╭╮╰╯│✗⎿]/);
  });

  it("collapses a multi-line message to one line", () => {
    const lines = formatActionableError(new Error("first\nsecond\r\nthird\tfourth"));
    expect(text([lines[0] ?? []])).toBe("✗ first second third fourth");
  });

  it("never says 'Unexpected Error'", () => {
    expect(text(formatActionableError(new Error("weird")))).not.toContain("Unexpected");
  });

  it("warnings and info are one line", () => {
    expect(formatNotice("Auto-repaired a tool call", "warning")).toHaveLength(1);
    expect(text(formatNotice("one\ntwo", "info"))).toBe("  one two");
  });
});

describe("stop reasons print why and what to do (CLI-INTERACTIVE-03, UX-COPY-01/05)", () => {
  it.each([
    ["budget_exceeded", "Stopped: this run cost $1.2000, over the $1 limit.", "budget.maxCostUsd"],
    ["policy_denied", "POLICY_DENIED: Stopped after 3 consecutive policy denials.", "Shift+Tab"],
    ["blocked_loop", undefined, "/undo"],
    [
      "blocked_checks",
      "Blocked: verification failed after 3 fix attempts (test): 2 failed",
      "maxFixAttempts",
    ],
  ] as const)("%s", (status, answer, nextHint) => {
    const out = text(formatStopReason(status, answer));
    expect(out).toContain("⚠ ");
    expect(out).toContain(`⎿ `);
    expect(out).toContain(nextHint);
    expect(out).not.toContain("POLICY_DENIED:");
    expect(out).not.toContain("Unexpected");
  });

  it("warning events become one line, error events the two-line form (CLI-INTERACTIVE-16)", () => {
    const s = makeState();
    const error = {
      code: "TOOL_ARGS_REPAIRED",
      class: "tool",
      retryable: false,
      audience: "user",
      userMessage: "Repaired a malformed tool call",
    };
    reduceEvent(s, ev("error.raised", { error, severity: "warning" }), rctx());
    expect(s.committedLines).toHaveLength(1);
    expect(text(s.committedLines)).toBe("⚠ Repaired a malformed tool call");
    s.committedLines.length = 0;
    reduceEvent(s, ev("error.raised", { error }), rctx());
    expect(s.committedLines).toHaveLength(2);
  });
});

describe("loop-written messages are never replayed (UX-COPY-27)", () => {
  it("maps each loop message to a short notice", () => {
    expect(
      loopNoticeText("Continue exactly where you stopped. Do not repeat what you already wrote."),
    ).toBe("Output limit hit, continuing…");
    expect(
      loopNoticeText(
        "Verification failed (attempt 1/3).\n- test: FAILED\n  a.ts:1 boom\nFix the root cause; do not weaken or skip tests.",
      ),
    ).toBe("Checks failed (1/3), fixing…");
    expect(loopNoticeText("SKILL BODY ".repeat(200))).toBe("Working on it…");
  });

  it("shows only the notice in scrollback", () => {
    const s = makeState();
    const body = "# Skill: deploy\n".repeat(30);
    reduceEvent(s, ev("user.message", { text: body, origin: "loop" }), rctx());
    const out = text(s.committedLines);
    expect(out).not.toContain("Skill: deploy");
    expect(s.committedLines).toHaveLength(1);
  });
});

describe("streaming fence tracking (CLI-INTERACTIVE-32)", () => {
  const slow = (t: string): number => {
    const fences = (end: number) =>
      t
        .slice(0, end)
        .split("\n")
        .filter((l) => l.startsWith("```")).length;
    let idx = t.lastIndexOf("\n\n");
    while (idx !== -1) {
      if (fences(idx) % 2 === 0) return idx;
      idx = idx === 0 ? -1 : t.lastIndexOf("\n\n", idx - 1);
    }
    return -1;
  };

  it("matches the old definition on fences, blank runs and CRLF", () => {
    const cases = [
      "",
      "a",
      "a\n\nb",
      "a\n\n\nb",
      "```ts\ncode\n\nmore\n```\n\nafter",
      "para\n\n```\nopen\n\nblock",
      "```\n```\n\n```\nx",
      "a\r\n\r\nb",
      "\n\n",
      "x\n\n```js\nlet a;\n\n",
    ];
    for (const c of cases) expect(lastCommittableBreak(c), JSON.stringify(c)).toBe(slow(c));
  });

  it("is linear: a 200k open code block takes well under a second", () => {
    const big = `intro\n\n\`\`\`\n${"line of code\n\n".repeat(15000)}`;
    const t0 = Date.now();
    for (let i = 0; i < 20; i++) lastCommittableBreak(big);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(lastCommittableBreak(big)).toBe(5);
  });
});

describe("tool output: collapsed to three lines, ctrl+o expands (spec)", () => {
  function finishedShell(s: InteractiveState, lines: number, id = "c1") {
    reduceEvent(
      s,
      ev("tool.proposed", { callId: id, name: "shell", args: { command: "npm test" }, risk: "R2" }),
      rctx(),
    );
    reduceEvent(s, ev("tool.started", { callId: id, name: "shell", args: {} }), rctx());
    const out = Array.from({ length: lines }, (_, i) => `${id}-line ${i + 1}`).join("\r\n");
    reduceEvent(
      s,
      ev("tool.output.delta", { callId: id, outputDelta: out, stream: "stdout" }),
      rctx(),
    );
    reduceEvent(s, ev("tool.completed", { callId: id, content: "{}" }), rctx());
  }

  it("shows three lines and a hint, then expands and collapses in place", () => {
    const s = makeState();
    finishedShell(s, 43);
    let out = text(s.committedLines);
    expect(out).toContain("     c1-line 43");
    expect(out).toContain("     c1-line 41");
    expect(out).not.toContain("c1-line 40");
    expect(out).toContain("… +40 earlier lines (ctrl+o to expand)");
    s.committedLines.push([{ text: "after", style: "text" }]);

    expect(toggleToolOutput(s, rctx())).toBe(true);
    out = text(s.committedLines);
    expect(out).toContain("c1-line 43");
    expect(out).not.toContain("ctrl+o to expand");
    expect(out.endsWith("after")).toBe(true);

    expect(toggleToolOutput(s, rctx())).toBe(true);
    expect(text(s.committedLines)).toContain("… +40 earlier lines (ctrl+o to expand)");
    expect(text(s.committedLines)).not.toContain("c1-line 1\n");
  });

  it("targets the latest output; 'all' expands every one", () => {
    const s = makeState();
    finishedShell(s, 10, "a");
    finishedShell(s, 12, "b");
    toggleToolOutput(s, rctx());
    expect(text(s.committedLines)).toContain("b-line 1\n");
    expect(text(s.committedLines)).not.toContain("a-line 1\n");
    toggleToolOutput(s, rctx(), true);
    expect(text(s.committedLines)).toContain("a-line 1\n");
  });

  it("does nothing (and says so) when there is no long output", () => {
    const s = makeState();
    finishedShell(s, 2);
    expect(toggleToolOutput(s, rctx())).toBe(false);
    expect(text(s.committedLines)).not.toContain("ctrl+o");
  });

  it("uses ASCII ellipsis and strips escapes", () => {
    const s = makeState();
    reduceEvent(
      s,
      ev("tool.proposed", { callId: "c", name: "shell", args: {}, risk: "R2" }),
      rctx(),
    );
    reduceEvent(
      s,
      ev("tool.output.delta", {
        callId: "c",
        outputDelta: "\x1b[31mred\x1b[0m\n2\n3\n4\n5",
        stream: "stdout",
      }),
      rctx(80, "ascii"),
    );
    reduceEvent(s, ev("tool.completed", { callId: "c", content: "{}" }), rctx(80, "ascii"));
    const out = text(s.committedLines);
    expect(out).toContain("     5");
    expect(out).not.toContain("red");
    expect(out).toContain("... +2 earlier lines");
    expect(out).not.toContain("\x1b");
  });
});

describe("working timer pauses while waiting for approval (spec)", () => {
  it("does not count the time spent on the approval card", () => {
    const clock = { t: 0 };
    const s = makeState(clock);
    s.turnStartedAt = 0;
    clock.t = 5_000;
    reduceEvent(
      s,
      ev("tool.proposed", { callId: "c", name: "shell", args: {}, risk: "R2" }),
      rctx(),
    );
    reduceEvent(s, ev("tool.approval.requested", { callId: "c" }), rctx());
    clock.t = 65_000; // a minute at the approval card
    reduceEvent(s, ev("tool.approval.resolved", { callId: "c" }), rctx());
    reduceEvent(s, ev("tool.started", { callId: "c", name: "shell", args: {} }), rctx());
    s.activeToolCards.clear();
    clock.t = 67_000;
    const line = lifecycleLine(s, rctx(), clock.t);
    expect(text(line ? [line] : [])).toContain("7s");
    expect(text(line ? [line] : [])).not.toContain("1m");
  });

  it("holds still while the card is open", () => {
    const clock = { t: 0 };
    const s = makeState(clock);
    s.turnStartedAt = 0;
    clock.t = 3_000;
    reduceEvent(
      s,
      ev("tool.proposed", { callId: "c", name: "shell", args: {}, risk: "R2" }),
      rctx(),
    );
    reduceEvent(s, ev("tool.approval.requested", { callId: "c" }), rctx());
    clock.t = 30_000;
    s.approvalPrompt = null;
    s.activeToolCards.clear();
    // Resolved on interrupt without an event: resuming is idempotent and exact.
    reduceEvent(s, ev("tool.approval.resolved", { callId: "c" }), rctx());
    reduceEvent(s, ev("tool.approval.resolved", { callId: "c" }), rctx());
    expect(s.pausedMs).toBe(27_000);
  });
});

describe("welcome box and help text (spec: startup, /help)", () => {
  it.each([40, 80, 200])("fits %i columns on every row", (width) => {
    const lines = welcomeBox(
      {
        cwd: "~/proj/日本語のフォルダ/👩‍👩‍👧‍👦",
        branch: "feature/very-long-branch-name",
        hasModel: true,
      },
      rctx(width),
    );
    for (const l of lines) expect(lineWidth(l)).toBeLessThanOrEqual(width - 1);
    const out = text(lines);
    expect(out).toContain("Welcome to Rylow");
    expect(out).not.toMatch(/v\d+\.\d+/);
    expect(out).not.toContain("Safety");
  });

  it("says /setup when there is no model, and is one line in plain mode and ASCII in --ascii", () => {
    const noModel = text(welcomeBox({ cwd: "~/p", hasModel: false }, rctx()));
    expect(noModel).toContain("No model yet · type /connect to add one");
    expect(noModel).not.toContain("run rylow");
    const plain = welcomeBox({ cwd: "C:\\Users\\me\\proj", hasModel: true }, rctx(), true);
    expect(plain).toHaveLength(1);
    expect(text(plain)).toContain("C:\\Users\\me\\proj");
    const ascii = text(welcomeBox({ cwd: "~/p", hasModel: true }, rctx(80, "ascii")));
    expect(ascii).not.toMatch(/[╭╮╰╯│─✻]/);
    expect(ascii).toContain("+--");
  });

  it("/help is a short overview without R0-R3, and /help all groups commands most used first", () => {
    const overview = getHelpSummary(80);
    expect(overview.split("\n").length).toBeLessThanOrEqual(30);
    expect(overview).not.toMatch(/\bR[0-3]\b/);
    expect(overview.indexOf("/help")).toBeLessThan(overview.indexOf("Keys"));
    const all = getHelpAll(80);
    expect(all.indexOf("Essentials")).toBeLessThan(all.indexOf("Session"));
    expect(all).not.toMatch(/^ {2}\/(todo|provider|exit) /m);
  });

  it("every key the help mentions is a key the app handles", () => {
    const names = KEY_ROWS.map(([k]) => k).join(" ");
    for (const k of ["Shift+Tab", "Ctrl+O", "PgUp / PgDn", "End / Ctrl+End", "Esc", "Ctrl+C"]) {
      expect(names).toContain(k);
    }
    expect(KEY_ROWS.map(([, d]) => d).join(" ")).not.toMatch(/\bR[0-3]\b/);
  });

  it("the shortcuts panel is at most eight rows and mentions Shift+drag", () => {
    for (const width of [40, 80, 200]) {
      const rows = shortcutsPanelRows(width);
      expect(rows.length).toBeLessThanOrEqual(8);
      expect(rows.join("\n")).toContain("Shift+drag");
      for (const r of rows) expect(lineWidth([{ text: `  ${r}` }])).toBeLessThanOrEqual(width);
    }
  });

  it("the panel is drawn above the composer when open", () => {
    const s = makeState();
    s.isRunning = false;
    s.shortcutsOpen = true;
    const live = text(buildFrame(s, rctx(100)).live);
    expect(live).toContain("Shift+Tab");
    expect(live).toContain("select text");
  });
});

describe("InteractiveApp (L4a)", () => {
  let tmpDir: string;
  let home: string;
  let app: InteractiveApp | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-l4a-"));
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-l4a-home-"));
    vi.stubEnv("RYLOW_HOME", home);
  });
  afterEach(async () => {
    app?.exit(0);
    app = undefined;
    vi.unstubAllEnvs();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    await fs.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  function make(
    turns: ConstructorParameters<typeof ScriptedClient>[0] = [],
    opts: Partial<ConstructorParameters<typeof InteractiveApp>[0]> = {},
  ) {
    const client = new ScriptedClient(turns);
    const { io, getOutput } = createMockIo(100, 30);
    app = new InteractiveApp({
      workspaceRoot: tmpDir,
      modelClient: client,
      model: "mock/echo",
      toolRegistry: createDefaultToolRegistry(),
      mode: "ask",
      trusted: true,
      io,
      plain: true,
      processEvents: new EventEmitter(),
      ...opts,
    });
    return { app, client, getOutput };
  }

  const committed = (a: InteractiveApp) => text(a.getState().committedLines);

  it("commits one welcome line and no second header or safety text", async () => {
    const { app: a } = make();
    await a.init();
    const out = committed(a);
    expect(out.match(/Welcome to Rylow/g)).toHaveLength(1);
    expect(out).not.toMatch(/Safety|Terminal AI Coding Agent|rylow {2}v/);
    expect(out).not.toContain("yolo");
  });

  it("yolo mode adds exactly one yellow line", async () => {
    await fs.writeFile(
      path.join(home, "settings.json"),
      JSON.stringify({ permissions: { allowYolo: true } }),
    );
    const { app: a } = make([], { mode: "yolo" });
    await a.init();
    const lines = a.getState().committedLines.filter((l) => text([l]).includes("yolo"));
    expect(lines).toHaveLength(1);
    expect(text(lines)).toBe("yolo mode: actions run without asking");
    expect(lines[0]?.[0]?.style).toBe("status.segment.ctx.warn");
  });

  it("with no model the in-app message says /connect, never 'run rylow'", async () => {
    const { app: a } = make([], { model: undefined });
    await a.init();
    await a.runTurn("hello");
    const out = committed(a);
    expect(out).toContain("/connect");
    expect(out).not.toMatch(/Run "rylow"/);
  });

  describe("keys", () => {
    it("Shift+Tab cycles the approval mode and shows it", async () => {
      const { app: a } = make();
      await a.init();
      const seen: string[] = [];
      for (let i = 0; i < 5; i++) {
        a.handleInput(key("tab", { shift: true }));
        seen.push(a.getState().mode);
      }
      expect(seen).toEqual(["auto-edit", "auto", "plan", "ask", "auto-edit"]);
      expect(a.getState().status.mode).toBe("auto-edit");
      expect(a.getState().notice?.text).toBe("Mode: auto-edit");
    });

    it("Shift+Tab never lands on yolo, and leaves yolo for ask", async () => {
      await fs.writeFile(
        path.join(home, "settings.json"),
        JSON.stringify({ permissions: { allowYolo: true } }),
      );
      const { app: a } = make([], { mode: "yolo" });
      await a.init();
      a.handleInput(key("tab", { shift: true }));
      expect(a.getState().mode).toBe("ask");
    });

    it("'?' toggles the shortcuts panel only on an empty composer", async () => {
      const { io } = createMockIo(100, 30);
      Object.assign(io.stdout, { isTTY: true });
      app = new InteractiveApp({
        workspaceRoot: tmpDir,
        modelClient: new ScriptedClient([]),
        model: "mock/echo",
        trusted: true,
        io,
        processEvents: new EventEmitter(),
      });
      const a = app;
      await a.init();
      a.handleInput(ch("?"));
      expect(a.getState().shortcutsOpen).toBe(true);
      expect(a.getState().composer.buffer).toBe("");
      a.handleInput(ch("?"));
      expect(a.getState().shortcutsOpen).toBe(false);
      a.handleInput(ch("?"));
      a.handleInput(key("escape"));
      expect(a.getState().shortcutsOpen).toBe(false);
      a.handleInput(ch("w"));
      a.handleInput(ch("?"));
      expect(a.getState().composer.buffer).toBe("w?");
    });
  });

  describe("scrolling clamps to what the renderer can show (TUI-RENDERER-22, CLI-INTERACTIVE-28)", () => {
    async function scrollApp() {
      const { io } = createMockIo(100, 30);
      Object.assign(io.stdout, { isTTY: true });
      app = new InteractiveApp({
        workspaceRoot: tmpDir,
        modelClient: new ScriptedClient([]),
        model: "mock/echo",
        trusted: true,
        io,
        processEvents: new EventEmitter(),
      });
      await app.init();
      // 50 committed lines, whatever the welcome box added.
      for (let i = 0; i < 50; i++) app.getState().committedLines.push([{ text: `row ${i}` }]);
      (app as unknown as { render(): void }).render(); // the renderer reports its limit as of the last frame
      return app;
    }

    it("PgUp past the top stops at the top, so PgDn moves at once", async () => {
      const a = await scrollApp();
      const max = (a as unknown as { maxScroll(): number }).maxScroll();
      expect(max).toBeGreaterThanOrEqual(30);
      expect(max).toBeLessThan(a.getState().committedLines.length); // the chat area stays on screen
      for (let i = 0; i < 60; i++) a.handleInput(key("pageup"));
      expect(a.getState().chatScrollOffset).toBe(max);
      const before = a.getState().chatScrollOffset ?? 0;
      a.handleInput(key("pagedown"));
      expect(a.getState().chatScrollOffset).toBeLessThan(before);
    });

    it("the renderer's own figure wins when it reports one", async () => {
      const a = await scrollApp();
      (a.getRenderer() as unknown as { getMaxScroll: () => number }).getMaxScroll = () => 7;
      for (let i = 0; i < 10; i++) a.handleInput(key("pageup"));
      expect(a.getState().chatScrollOffset).toBe(7);
    });

    it("the wheel clamps, End jumps to latest on an empty composer, Ctrl+End always", async () => {
      const a = await scrollApp();
      (a.getRenderer() as unknown as { getMaxScroll: () => number }).getMaxScroll = () => 10;
      for (let i = 0; i < 10; i++) {
        a.handleInput({ type: "mouse", x: 1, y: 1, button: 64, action: "wheel" } as never);
      }
      expect(a.getState().chatScrollOffset).toBe(10);
      a.handleInput({ type: "mouse", x: 1, y: 1, button: 65, action: "wheel" } as never);
      expect(a.getState().chatScrollOffset).toBe(7);
      a.handleInput(key("end"));
      expect(a.getState().chatScrollOffset).toBe(0);

      a.handleInput(key("pageup"));
      a.handleInput(ch("x"));
      a.handleInput(key("end"));
      expect(a.getState().chatScrollOffset).not.toBe(0); // End edits the text when it is not empty
      a.handleInput(key("end", { ctrl: true }));
      expect(a.getState().chatScrollOffset).toBe(0);
    });

    it("never goes negative", async () => {
      const a = await scrollApp();
      for (let i = 0; i < 5; i++) a.handleInput(key("pagedown"));
      expect(a.getState().chatScrollOffset).toBe(0);
    });
  });

  describe("Esc and Ctrl+C", () => {
    it("Esc while the slash popup is open closes only the popup, the turn keeps running (CLI-INTERACTIVE-05)", async () => {
      const { app: a } = make([{ text: "slow", delayMs: 2000 }]);
      await a.init();
      const turn = a.runTurn("go");
      await until(() => a.getState().isRunning);
      a.handleInput(ch("/"));
      expect(a.getState().autocomplete?.items.length ?? 0).toBeGreaterThan(0);
      a.handleInput(key("escape"));
      expect(a.getState().autocomplete).toBeNull();
      expect(a.getState().isRunning).toBe(true);
      expect(a.getState().interrupting).toBeFalsy();
      a.handleInput(key("escape"));
      await turn;
      expect(a.getState().isRunning).toBe(false);
    });

    it("Esc during an approval denies that action only; the turn goes on", async () => {
      const { app: a, client } = make([
        { toolCalls: [{ id: "w1", name: "write_file", args: { path: "a.txt", content: "x" } }] },
        { text: "Okay, I will not write it." },
      ]);
      await a.init();
      const turn = a.runTurn("write a file");
      await until(() => a.getState().approvalPrompt !== null);
      a.handleInput(key("escape"));
      await turn;
      expect(client.requests).toHaveLength(2); // the model was told and answered
      expect(committed(a)).toContain("Okay, I will not write it.");
      expect(committed(a)).not.toContain("Interrupted");
      await expect(fs.access(path.join(tmpDir, "a.txt"))).rejects.toThrow();
    });

    it("the first Ctrl+C after an interrupt warns; only a press with nothing to do arms the exit (CLI-INTERACTIVE-20)", async () => {
      const { app: a } = make([{ text: "slow", delayMs: 2000 }]);
      await a.init();
      const turn = a.runTurn("go");
      await until(() => a.getState().isRunning);
      a.handleInput(ctrlC);
      await turn;
      expect(a.getState().notice).toBeUndefined();
      a.handleInput(ctrlC);
      expect(a.getState().notice?.text).toBe("Press Ctrl+C again to exit");
      expect((a as unknown as { isExiting: boolean }).isExiting).toBe(false);
      a.handleInput(ctrlC);
      expect((a as unknown as { isExiting: boolean }).isExiting).toBe(true);
    });

    it("clearing the composer does not arm the exit either", async () => {
      const { app: a } = make();
      await a.init();
      a.getState().composer.buffer = "draft";
      a.getState().composer.cursor = 5;
      a.handleInput(ctrlC);
      a.handleInput(ctrlC);
      expect((a as unknown as { isExiting: boolean }).isExiting).toBe(false);
      expect(a.getState().notice?.text).toBe("Press Ctrl+C again to exit");
    });

    it("a second Ctrl+C after more than 2 s only warns again", async () => {
      let t = 0;
      const { app: a } = make([], { clock: () => t });
      await a.init();
      a.handleInput(ctrlC);
      t = 2500;
      a.handleInput(ctrlC);
      expect((a as unknown as { isExiting: boolean }).isExiting).toBe(false);
      t = 3000;
      a.handleInput(ctrlC);
      expect((a as unknown as { isExiting: boolean }).isExiting).toBe(true);
    });
  });

  describe("interrupt cleans up (CLI-INTERACTIVE-04/27, spec)", () => {
    it("closes open cards as interrupted, keeps partial text, and drops queued prompts", async () => {
      const { app: a } = make(
        [
          {
            toolCalls: [
              { id: "s1", name: "shell", args: { command: "sleep 30", description: "wait" } },
            ],
          },
        ],
        { mode: "yolo" },
      );
      await fs.writeFile(
        path.join(home, "settings.json"),
        JSON.stringify({ permissions: { allowYolo: true } }),
      );
      await a.init();
      const turn = a.runTurn("run it");
      await until(
        () => a.getState().activeToolCards.size > 0 || a.getState().approvalPrompt !== null,
      );
      void a.runTurn("second prompt");
      void a.runTurn("third prompt");
      expect(a.getState().queuedPrompts).toHaveLength(2);
      a.getState().currentAssistantStreaming = "partial answer";
      a.handleInput(ctrlC);
      await turn;
      await new Promise((r) => setTimeout(r, 30));
      const s = a.getState();
      expect(s.isRunning).toBe(false);
      expect(s.queuedPrompts).toHaveLength(0);
      expect(s.activeToolCards.size).toBe(0);
      expect(s.currentAssistantStreaming).toBe("");
      expect(s.streamHeaderCommitted).toBeFalsy();
      const out = committed(a);
      expect(out).toContain("partial answer");
      expect(out).toContain("⊘ Interrupted");
      expect(out).not.toContain("Interrupted by user");
      expect(out).toContain("Dropped 2 queued prompts");
      expect(out).not.toContain("second prompt\n  ");
    });

    it("a new turn started right after an interrupt keeps its own abort controller (CLI-INTERACTIVE-02)", async () => {
      const { app: a } = make([
        { text: "first", delayMs: 3000 },
        { text: "second", delayMs: 3000 },
      ]);
      await a.init();
      const first = a.runTurn("one");
      await until(() => a.getState().isRunning);
      a.handleInput(key("escape"));
      await first;
      const second = a.runTurn("two");
      await until(() => a.getState().isRunning);
      const controller = (a as unknown as { activeAbortController: AbortController | null })
        .activeAbortController;
      expect(controller).not.toBeNull();
      expect(controller?.signal.aborted).toBe(false);
      a.handleInput(key("escape"));
      expect(controller?.signal.aborted).toBe(true);
      await second;
      expect(a.getState().isRunning).toBe(false);
    });
  });

  describe("submissions", () => {
    it("a prompt that starts with an absolute path goes to the model, not the command table (CLI-INTERACTIVE-21)", async () => {
      const { app: a, client } = make([{ text: "ok" }, { text: "ok" }]);
      await a.init();
      a.handleInput(ch("/"));
      for (const c of "usr/bin/node crashes") a.handleInput(ch(c));
      a.handleInput(key("enter"));
      await until(() => client.requests.length > 0);
      expect(committed(a)).not.toContain("Unknown command");
      expect(JSON.stringify(client.requests[0])).toContain("/usr/bin/node crashes");

      // "//" escapes a single word that would otherwise be a command.
      a.getState().composer.buffer = "";
      for (const c of "//help me") a.handleInput(ch(c));
      a.handleInput(key("enter"));
      await until(() => client.requests.length > 1);
      expect(JSON.stringify(client.requests.at(-1))).toContain("/help me");
    });

    it("a Windows path as the first word is a prompt too", async () => {
      const { app: a, client } = make([{ text: "ok" }]);
      await a.init();
      await (a as unknown as { handleSubmission(t: string): Promise<void> }).handleSubmission(
        "/c/Users/me/proj fails to build",
      );
      expect(client.requests).toHaveLength(1);
    });

    it("recalled slash entries do not trap Up/Down (CLI-INTERACTIVE-06)", async () => {
      const { app: a } = make([{ text: "ok" }]);
      await a.init();
      const s = a.getState();
      s.composer.history = ["/model", "fix the bug", "/status"];
      a.handleInput(key("up"));
      expect(s.composer.buffer).toBe("/status");
      expect(s.autocomplete).toBeNull();
      a.handleInput(key("up"));
      expect(s.composer.buffer).toBe("fix the bug");
      a.handleInput(key("up"));
      expect(s.composer.buffer).toBe("/model");
      a.handleInput(key("down"));
      expect(s.composer.buffer).toBe("fix the bug");
    });

    it("'!cmd' runs through the normal approval path and shows a tool card", async () => {
      const { app: a, client } = make([]);
      await a.init();
      for (const c of "!echo hello-from-bang > bang.txt") a.handleInput(ch(c));
      a.handleInput(key("enter"));
      await until(() => a.getState().approvalPrompt !== null);
      expect(a.getState().approvalPrompt?.name).toBe("shell");
      expect(a.getState().approvalPrompt?.args.command).toBe("echo hello-from-bang > bang.txt");
      a.handleInput(ch("y"));
      await until(() => !a.getState().isRunning);
      expect(client.requests).toHaveLength(0); // no model was called
      const out = committed(a);
      expect(out).toContain("> !echo hello-from-bang > bang.txt");
      expect(out).toMatch(/● Bash echo hello-from-bang > bang.txt/);
      expect((await fs.readFile(path.join(tmpDir, "bang.txt"), "utf8")).trim()).toBe(
        "hello-from-bang",
      );
    });

    it("a read-only '!cmd' runs without a prompt, as any safe command would", async () => {
      const { app: a } = make([]);
      await a.init();
      for (const c of "!echo quick") a.handleInput(ch(c));
      a.handleInput(key("enter"));
      await until(() => !a.getState().isRunning && committed(a).includes("quick"));
      expect(committed(a)).toContain("     quick");
    });

    it("'!cmd' denied with Esc runs nothing", async () => {
      const { app: a } = make([]);
      await a.init();
      for (const c of "!echo nope > bang.txt") a.handleInput(ch(c));
      a.handleInput(key("enter"));
      await until(() => a.getState().approvalPrompt !== null);
      a.handleInput(key("escape"));
      await until(() => !a.getState().isRunning);
      await expect(fs.access(path.join(tmpDir, "bang.txt"))).rejects.toThrow();
    });
  });

  describe("a run that stops says why (CLI-INTERACTIVE-03)", () => {
    it("repeated denials print the reason and the next step, not silence", async () => {
      const denied = (n: number) => ({
        toolCalls: [{ id: `w${n}`, name: "write_file", args: { path: `f${n}.txt`, content: "x" } }],
      });
      const { app: a } = make([denied(1), denied(2), denied(3), denied(4), { text: "never" }], {
        mode: "plan",
      });
      await a.init();
      await a.runTurn("write files");
      const out = committed(a);
      expect(out).toContain("⚠ Stopped after 3 consecutive policy denials");
      expect(out).toContain("⎿ Press Shift+Tab to change the approval mode");
      expect(out).not.toContain("Unexpected Error");
    });
  });

  describe("exit", () => {
    it("prints how to resume the session after a conversation, and nothing when there was none", async () => {
      const { app: a, getOutput } = make([{ text: "hello" }]);
      await a.init();
      await a.runTurn("hi");
      const id = a.getState().sessionId;
      a.exit(0);
      await new Promise((r) => setTimeout(r, 50));
      expect(getOutput()).toContain(`Resume this session: rylow resume ${id.slice(0, 16)}`);
      expect(getOutput()).not.toContain(id);

      const { app: b, getOutput: out2 } = make([]);
      await b.init();
      b.exit(0);
      await new Promise((r) => setTimeout(r, 50));
      expect(out2()).not.toContain("Resume this session");
    });
  });

  describe("selectors", () => {
    it("opening a second selector resolves the first with null instead of orphaning it (CLI-INTERACTIVE-22)", async () => {
      const { app: a } = make();
      await a.init();
      const first = a.openSelector("First", [{ id: "a", label: "A" }]);
      const second = a.openSelector("Second", [{ id: "b", label: "B" }]);
      await expect(first).resolves.toBeNull();
      expect(a.getState().selector?.title).toBe("Second");
      a.handleInput(key("enter"));
      await expect(second).resolves.toMatchObject({ id: "b" });
    });

    it("opening a selector or input after exit resolves null at once", async () => {
      const { app: a } = make();
      await a.init();
      a.exit(0);
      await expect(a.openSelector("x", [{ id: "a", label: "A" }])).resolves.toBeNull();
      await expect(a.openTextInput("x")).resolves.toBeNull();
    });
  });

  it("reads COLORFGBG at start-up even when the theme is not auto (CLI-INTERACTIVE-26)", async () => {
    const { io } = createMockIo(100, 30);
    (io.env as Record<string, string>).COLORFGBG = "0;15";
    const { app: a } = make([], { io, theme: "dark" });
    await a.init();
    const bg = (a as unknown as { terminalBackground?: { r: number; g: number; b: number } })
      .terminalBackground;
    expect(bg?.r).toBeGreaterThan(200); // a light terminal
  });
});

describe("tool output tail and ctrl+o after /clear (review 8, 9)", () => {
  function finish(s: InteractiveState, output: string, id = "t") {
    reduceEvent(
      s,
      ev("tool.proposed", { callId: id, name: "shell", args: { command: "x" }, risk: "R2" }),
      rctx(),
    );
    reduceEvent(s, ev("tool.started", { callId: id, name: "shell", args: {} }), rctx());
    reduceEvent(
      s,
      ev("tool.output.delta", { callId: id, outputDelta: output, stream: "stdout" }),
      rctx(),
    );
    reduceEvent(s, ev("tool.completed", { callId: id, content: "{}" }), rctx());
  }

  it("keeps the pass/fail summary at the end visible", () => {
    const s = makeState();
    finish(
      s,
      `${Array.from({ length: 30 }, (_, i) => `test ${i} ok`).join("\n")}\nTests  30 passed (30)`,
    );
    expect(text(s.committedLines)).toContain("Tests  30 passed (30)");
  });

  it("drops the half line a full 4 KB buffer starts with", () => {
    const s = makeState();
    const out = `cut-off-start ${"x".repeat(4100)}\nline b\nline c\nline d\nline e`;
    reduceEvent(
      s,
      ev("tool.proposed", { callId: "k", name: "shell", args: {}, risk: "R2" }),
      rctx(),
    );
    reduceEvent(
      s,
      ev("tool.output.delta", { callId: "k", outputDelta: out, stream: "stdout" }),
      rctx(),
    );
    reduceEvent(s, ev("tool.completed", { callId: "k", content: "{}" }), rctx());
    const shown = text(s.committedLines);
    expect(shown).toContain("line e");
    expect(shown).not.toContain("xxxx");
  });

  it("ctrl+o reports nothing to expand once the scrollback was cleared", () => {
    const s = makeState();
    finish(s, Array.from({ length: 12 }, (_, i) => `l${i}`).join("\n"));
    expect(toggleToolOutput(s, rctx())).toBe(true);
    s.committedLines.length = 0; // what /clear does
    expect(toggleToolOutput(s, rctx())).toBe(false);
  });
});
