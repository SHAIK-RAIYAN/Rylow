import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createComposerState, type RenderCtx, rylowDarkTheme } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import {
  appendHistory,
  HISTORY_LIMIT,
  historyFile,
  loadHistory,
  looksSecret,
} from "../src/interactive/history.js";
import { buildFrame } from "../src/interactive/reducer.js";
import type { InteractiveState } from "../src/interactive/types.js";
import { createMockIo, ScriptedClient } from "./helpers/app-harness.js";

describe("prompt history file (P12-T07)", () => {
  let home: string;
  beforeEach(async () => {
    home = await fsp.mkdtemp(path.join(os.tmpdir(), "rylow-hist-"));
  });
  afterEach(async () => {
    await fsp.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  it("keeps prompts per workspace, oldest first, and survives reloads", () => {
    const a = historyFile(home, path.join(home, "proj-a"));
    const b = historyFile(home, path.join(home, "proj-b"));
    appendHistory(a, "first in a");
    appendHistory(b, "only in b");
    appendHistory(a, "second in a\nwith a second line");
    expect(loadHistory(a)).toEqual(["first in a", "second in a\nwith a second line"]);
    expect(loadHistory(b)).toEqual(["only in b"]);
    expect(loadHistory(historyFile(home, path.join(home, "other")))).toEqual([]);
    expect(fs.readFileSync(a.path, "utf8").trim().split("\n")).toHaveLength(3);
  });

  it("loads only the last 500 entries of a workspace", () => {
    const f = historyFile(home, path.join(home, "p"));
    for (let i = 0; i < HISTORY_LIMIT + 25; i++) appendHistory(f, `prompt ${i}`);
    const loaded = loadHistory(f);
    expect(loaded).toHaveLength(HISTORY_LIMIT);
    expect(loaded[0]).toBe("prompt 25");
    expect(loaded[loaded.length - 1]).toBe(`prompt ${HISTORY_LIMIT + 24}`);
  });

  it("never stores a line that looks like it holds a secret", () => {
    const f = historyFile(home, path.join(home, "p"));
    const secret = "use key sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd";
    expect(looksSecret(secret)).toBe(true);
    expect(appendHistory(f, secret)).toBeUndefined();
    expect(
      appendHistory(f, "OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz0123456789ABCD"),
    ).toBeUndefined();
    appendHistory(f, "a normal prompt");
    expect(loadHistory(f)).toEqual(["a normal prompt"]);
    expect(fs.readFileSync(f.path, "utf8")).not.toContain("sk-");
  });

  it("skips empty and huge entries, tolerates a corrupt line, and reports a write failure", () => {
    const f = historyFile(home, path.join(home, "p"));
    appendHistory(f, "   ");
    appendHistory(f, "x".repeat(30_000));
    appendHistory(f, "good");
    fs.appendFileSync(f.path, "{not json\n");
    appendHistory(f, "also good");
    expect(loadHistory(f)).toEqual(["good", "also good"]);
    // A path whose parent is a file cannot be written: the caller gets a message, not an exception.
    const blocked = historyFile(path.join(f.path, "nested"), home);
    expect(appendHistory(blocked, "x")).toMatch(/Could not save prompt history/);
  });

  it("compacts a very large file to the last entries per workspace", () => {
    const f = historyFile(home, path.join(home, "p"));
    const g = historyFile(home, path.join(home, "q"));
    // Pre-seed the bulk of the large file in one write to avoid 2,000+ WindowsDefender
    // sync append scans while still exercising appendHistory compaction past 2,000 lines.
    const preSeed: string[] = [];
    for (let i = 0; i < 1990; i++) {
      const target = i % 2 ? f : g;
      preSeed.push(JSON.stringify({ ws: target.workspace, text: `entry ${i}`, ts: i }));
    }
    fs.mkdirSync(path.dirname(f.path), { recursive: true });
    fs.writeFileSync(f.path, `${preSeed.join("\n")}\n`, "utf8");
    for (let i = 1990; i < 2100; i++) appendHistory(i % 2 ? f : g, `entry ${i}`, i);
    const lines = fs.readFileSync(f.path, "utf8").trim().split("\n").length;
    expect(lines).toBeLessThan(2100);
    expect(loadHistory(f).length).toBeLessThanOrEqual(HISTORY_LIMIT);
    expect(loadHistory(f)[loadHistory(f).length - 1]).toBe("entry 2099");
    expect(loadHistory(g)[loadHistory(g).length - 1]).toBe("entry 2098");
  });
});

describe("history and the composer in the app (P12-T07)", () => {
  let tmpDir: string;
  let home: string;
  beforeEach(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "rylow-histapp-"));
    home = await fsp.mkdtemp(path.join(os.tmpdir(), "rylow-histapp-home-"));
    vi.stubEnv("RYLOW_HOME", home);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await fsp.rm(tmpDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    await fsp.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  const press = (text: string) =>
    ({
      type: "key",
      key: "char",
      text,
      ctrl: false,
      alt: false,
      shift: false,
      meta: false,
      kind: "press",
    }) as const;
  const enter = { ...press(""), key: "enter", text: undefined } as const;

  function makeApp() {
    const { io } = createMockIo();
    return new InteractiveApp({
      workspaceRoot: tmpDir,
      modelClient: new ScriptedClient([]),
      model: "mock/echo",
      trusted: true,
      mode: "ask",
      io,
      plain: true,
    });
  }

  it("records submitted prompts and loads them into the next session's Up-arrow history", async () => {
    const a = makeApp();
    await a.init();
    for (const c of "/help topic") a.handleInput(press(c));
    a.handleInput(enter);
    await vi.waitFor(() => expect(loadHistory(historyFile(home, tmpDir))).toContain("/help topic"));
    await a.dispose();

    const b = makeApp();
    await b.init();
    expect(b.getState().composer.history).toContain("/help topic");
    await b.dispose();
  });

  it("does not record a prompt that contains a secret", async () => {
    const a = makeApp();
    await a.init();
    for (const c of "key sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd")
      a.handleInput(press(c));
    a.handleInput(enter);
    await new Promise((r) => setTimeout(r, 50));
    expect(loadHistory(historyFile(home, tmpDir))).toEqual([]);
    await a.dispose();
  });
});

describe("the composer stays visible while a turn runs (P12-T07)", () => {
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
  const stateWith = (isRunning: boolean): InteractiveState =>
    ({
      workspaceRoot: "/w",
      sessionId: "s",
      session: {},
      model: "m",
      mode: "ask",
      isRunning,
      queuedPrompts: [],
      shouldQuit: false,
      committedLines: [],
      activeToolCards: new Map(),
      currentAssistantStreaming: "",
      composer: createComposerState(),
      approvalPrompt: null,
      status: { model: "m", mode: "ask" },
      costUsd: 0,
      totalTokens: 0,
    }) as unknown as InteractiveState;

  it("shows the dimmed composer with the queue hint and a cursor, instead of nothing", () => {
    const frame = buildFrame(stateWith(true), rctx);
    const text = frame.live.map((l) => l.map((s) => s.text).join("")).join("\n");
    expect(text).toContain("Enter to queue");
    // The working row owns the interrupt hint; the composer does not repeat it.
    expect(text).not.toContain("Esc to interrupt");
    expect(frame.cursor).not.toBeNull();
    const idle = buildFrame(stateWith(false), rctx);
    expect(idle.live.map((l) => l.map((s) => s.text).join("")).join("\n")).toContain(
      "Ask anything",
    );
  });

  it("hides it again while an approval card asks", () => {
    const s = stateWith(true);
    s.approvalPrompt = {
      callId: "c",
      name: "shell",
      args: {},
      risk: "R2",
      resolve: () => undefined,
    };
    const text = buildFrame(s, rctx)
      .live.map((l) => l.map((x) => x.text).join(""))
      .join("\n");
    expect(text).toContain("Run command?");
    expect(text).not.toContain("Enter to queue");
  });
});
