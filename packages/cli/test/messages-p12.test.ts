import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { RYLOW_VERSION, type RylowEvent } from "@rylow/protocol";
import {
  createComposerState,
  DEFAULT_SLASH_COMMANDS,
  lineWidth,
  type RenderCtx,
  rylowDarkTheme,
} from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { executeSlashCommand } from "../src/interactive/commands.js";
import { HELP_TOPICS } from "../src/interactive/help.js";
import { buildFrame, reduceEvent } from "../src/interactive/reducer.js";
import type { InteractiveState } from "../src/interactive/types.js";
import { createMockIo } from "./helpers/app-harness.js";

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
};

function makeState(windowTokens: number | null = 200_000): InteractiveState {
  return {
    workspaceRoot: "/w",
    sessionId: "s",
    session: {} as InteractiveState["session"],
    model: "mock/big",
    mode: "ask",
    isRunning: false,
    contextWindowOf: (m) => (m === "mock/small" ? 100_000 : (windowTokens ?? undefined)),
    queuedPrompts: [],
    shouldQuit: false,
    committedLines: [],
    activeToolCards: new Map(),
    currentAssistantStreaming: "",
    composer: createComposerState(),
    approvalPrompt: null,
    status: { model: "mock/big", mode: "ask" } as InteractiveState["status"],
    costUsd: 0,
    totalTokens: 0,
  };
}

const ev = (type: string, data: unknown) => ({ type, data }) as unknown as RylowEvent;
const rows = (s: InteractiveState) => s.committedLines.map((l) => l.map((x) => x.text).join(""));

describe("context percentage (P12-T06)", () => {
  it("is the last request's input over the model window, not a running total", () => {
    const s = makeState();
    reduceEvent(
      s,
      ev("usage.recorded", { inputTokens: 40_000, cachedInputTokens: 10_000, outputTokens: 500 }),
      rctx,
    );
    expect(s.status.contextPercent).toBe(25);
    // A second, smaller request: the percentage follows the context, it does not accumulate.
    reduceEvent(s, ev("usage.recorded", { inputTokens: 20_000, outputTokens: 500 }), rctx);
    expect(s.status.contextPercent).toBe(10);
    expect(s.totalTokens).toBe(40_000 + 500 + 20_000 + 500);
  });

  it("follows a model switch and a compaction, and caps at 100", () => {
    const s = makeState();
    reduceEvent(s, ev("usage.recorded", { inputTokens: 40_000 }), rctx);
    expect(s.status.contextPercent).toBe(20);
    reduceEvent(
      s,
      ev("model.switched", { previousModel: "mock/big", newModel: "mock/small", reason: "user" }),
      rctx,
    );
    expect(s.status.contextPercent).toBe(40);
    reduceEvent(
      s,
      ev("context.compacted", { tier: "T1", beforeTokens: 40_000, afterTokens: 10_000 }),
      rctx,
    );
    expect(s.status.contextPercent).toBe(10);
    reduceEvent(s, ev("usage.recorded", { inputTokens: 500_000 }), rctx);
    expect(s.status.contextPercent).toBe(100);
  });

  it("is hidden when the model's window is unknown (no made-up 128000)", () => {
    const s = makeState(null);
    reduceEvent(s, ev("usage.recorded", { inputTokens: 40_000 }), rctx);
    expect(s.status.contextPercent).toBeUndefined();
  });
});

describe("blank lines between turns (P12-T06)", () => {
  it("separates the user message, the reply and tool cards with single blank lines", () => {
    const s = makeState();
    reduceEvent(s, ev("user.message", { text: "fix it" }), rctx);
    reduceEvent(
      s,
      ev("assistant.message", { content: [{ type: "text", text: "Looking now." }] }),
      rctx,
    );
    reduceEvent(
      s,
      ev("tool.proposed", { callId: "c", name: "read_file", args: { path: "a.ts" }, risk: "R0" }),
      rctx,
    );
    reduceEvent(
      s,
      ev("tool.completed", { callId: "c", name: "read_file", content: "{}", ok: true }),
      rctx,
    );
    reduceEvent(
      s,
      ev("assistant.message", { content: [{ type: "text", text: "All done." }] }),
      rctx,
    );
    const out = rows(s);
    expect(out.map((r) => r.replace(/ +\d+\.\ds$/, ""))).toEqual([
      "› fix it",
      "",
      "  Looking now.",
      "",
      "  ✓ read_file  a.ts",
      "",
      "  All done.",
      "",
    ]);
  });

  it("never stacks two blank lines, including across streamed paragraphs", () => {
    const s = makeState();
    reduceEvent(s, ev("user.message", { text: "go" }), rctx);
    reduceEvent(s, ev("assistant.delta", { textDelta: "First paragraph.\n\nSecond " }), rctx);
    reduceEvent(s, ev("assistant.delta", { textDelta: "paragraph.\n\nThird." }), rctx);
    reduceEvent(
      s,
      ev("assistant.message", {
        content: [{ type: "text", text: "First paragraph.\n\nSecond paragraph.\n\nThird." }],
      }),
      rctx,
    );
    const out = rows(s);
    expect(out).toEqual([
      "› go",
      "",
      "  First paragraph.",
      "",
      "  Second paragraph.",
      "",
      "  Third.",
      "",
    ]);
    for (let i = 1; i < out.length; i++) expect(out[i] === "" && out[i - 1] === "").toBe(false);
    expect(buildFrame(s, rctx).committed).toBe(s.committedLines);
  });

  it("dims loop-written notices (still not a message the user typed)", () => {
    const s = makeState();
    reduceEvent(s, ev("user.message", { text: "Continue.", origin: "loop" }), rctx);
    expect(s.committedLines[0]?.[0]?.style).toBe("text.subtle");
  });
});

describe("/help adapts to the terminal width (P12-T06)", () => {
  const stateWith = (cols: number) =>
    ({ ...makeState(), columns: () => cols }) as unknown as InteractiveState;

  it("renders every topic as a table that fits 50, 80 and 120 columns, without boxes", async () => {
    for (const cols of [50, 80, 120]) {
      for (const id of Object.keys(HELP_TOPICS)) {
        const res = await executeSlashCommand(`/help ${id}`, stateWith(cols));
        for (const line of (res.message ?? "").split("\n")) {
          expect(lineWidth([{ text: line }]), `${id} @${cols}: ${line}`).toBeLessThanOrEqual(
            cols - 1,
          );
          expect(line).not.toMatch(/[╭╮╰╯│]/);
        }
      }
    }
  });

  it("is two columns when there is room and stacked when there is not", async () => {
    const wide = (await executeSlashCommand("/help keys", stateWith(100))).message ?? "";
    expect(wide).toMatch(/^ {2}Enter +Send the prompt/m);
    const narrow = (await executeSlashCommand("/help keys", stateWith(36))).message ?? "";
    expect(narrow).toMatch(/^ {2}Enter$/m);
    expect(narrow).toMatch(/^ {6}\S/m);
  });

  it("/help all lists every slash command from the registry the autocomplete popup uses", async () => {
    const res = await executeSlashCommand("/help all", stateWith(120));
    const text = res.message ?? "";
    // Every command is listed (an alias is folded into the command it repeats).
    for (const c of DEFAULT_SLASH_COMMANDS) expect(text).toContain(c.command);
    expect(text).toContain("Essentials");
    expect(text.indexOf("Essentials")).toBeLessThan(text.indexOf("Advanced"));
    expect(text).not.toMatch(/^ {2}\/todo /m);
    expect(text).toContain("Keys");
    for (const line of text.split("\n")) expect(line.length).toBeLessThanOrEqual(119);
  });
});

describe("welcome line with the git branch (P12-T06)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-hdr-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  async function headerOf(
    workspace: string,
  ): Promise<{ header: string; branch: string | undefined }> {
    const { io } = createMockIo();
    const app = new InteractiveApp({
      workspaceRoot: workspace,
      model: "mock/echo",
      io,
      plain: true,
      trusted: true,
    });
    await app.init();
    const header =
      app
        .getState()
        .committedLines[0]?.map((s) => s.text)
        .join("") ?? "";
    const branch = app.getState().status.gitBranch;
    await app.dispose();
    return { header, branch };
  }

  it("shows version, directory and the branch, and fills the status line's gitBranch", async () => {
    const run = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
    run("init", "-q", "-b", "feat-x");
    run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
    const { header, branch } = await headerOf(dir);
    expect(branch).toBe("feat-x");
    expect(header).toContain("Welcome to Rylow");
    expect(header).not.toContain(RYLOW_VERSION);
    expect(header).toContain("· feat-x");
  });

  it("has no branch segment outside a repository", async () => {
    const { header, branch } = await headerOf(dir);
    expect(branch).toBeUndefined();
    expect(header).toContain("Welcome to Rylow");
    expect(header).toContain("cwd:");
    expect(header).not.toContain("· feat");
  });
});
