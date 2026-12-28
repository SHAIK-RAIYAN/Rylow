import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { InputEvent } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import {
  editInExternalEditor,
  NO_EDITOR_MESSAGE,
  resolveEditor,
  splitCommand,
} from "../src/interactive/external-editor.js";
import { FileIndex, fuzzyScore, gitignoreRule, walkFiles } from "../src/interactive/file-index.js";
import { KEY_ROWS, shortcutsPanelRows } from "../src/interactive/help.js";
import { mentionAt, mentionedFiles, withMentionNote } from "../src/interactive/mentions.js";
import { buildFrame } from "../src/interactive/reducer.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import { createMockIo, ScriptedClient } from "./helpers/app-harness.js";

const text = (lines: { text: string }[][]) =>
  lines.map((l) => l.map((s) => s.text).join("")).join("\n");

const key = (
  k: Extract<InputEvent, { type: "key" }>["key"],
  mods: Partial<{ ctrl: boolean; alt: boolean; shift: boolean }> = {},
  t?: string,
): InputEvent => ({
  type: "key",
  key: k,
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
  kind: "press",
  ...(t !== undefined ? { text: t } : {}),
  ...mods,
});
const ch = (c: string, mods: Partial<{ ctrl: boolean; alt: boolean }> = {}) => key("char", mods, c);

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("input lane (UX2)", () => {
  let tmpDir: string;
  let home: string;
  let app: InteractiveApp | undefined;

  beforeEach(async () => {
    tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "rylow-input-")));
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-input-home-"));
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
    env: Record<string, string> = {},
  ) {
    const client = new ScriptedClient(turns);
    const { io } = createMockIo(100, 30);
    Object.assign(io.env, env);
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
    return { app, client };
  }

  const frame = (a: InteractiveApp) => text(buildFrame(a.getState(), a.renderContext()).live);
  const statusRow = (a: InteractiveApp) => {
    const live = buildFrame(a.getState(), a.renderContext()).live;
    return text([live[live.length - 1] ?? []]);
  };

  describe("key hints (UX2-I08)", () => {
    it("the left hint follows what is being done", async () => {
      const { app: a } = make();
      await a.init();
      expect(statusRow(a)).toContain("? for shortcuts");
      a.handleInput(ch("h"));
      expect(statusRow(a)).toContain("Enter send · Shift+Enter newline");
      expect(statusRow(a)).not.toContain("? for shortcuts");
      a.handleInput(key("backspace"));
      a.handleInput(ch("/"));
      expect(statusRow(a)).toContain("Tab complete");
      a.handleInput(key("backspace"));
      a.handleInput(ch("!"));
      expect(statusRow(a)).toContain("Enter run");
    });

    it("'@' says Tab inserts a file", async () => {
      const { app: a } = make();
      await a.init();
      a.handleInput(ch("a"));
      a.handleInput(ch(" "));
      a.handleInput(ch("@"));
      expect(statusRow(a)).toContain("Tab insert file");
    });

    it("while a turn runs the status row has no left hint", async () => {
      const { app: a } = make([{ text: "slow", delayMs: 150 }]);
      await a.init();
      const turn = a.runTurn("work");
      await until(() => a.getState().isRunning);
      expect(statusRow(a)).not.toContain("shortcuts");
      expect(statusRow(a)).not.toContain("Enter send");
      await turn;
    });

    it("the shortcuts panel and /help keys list what works", () => {
      const names = KEY_ROWS.map(([k]) => k).join(" ");
      for (const k of ["Ctrl+R", "Ctrl+G", "@", "Esc Esc", "Ctrl+K / U / W", "Alt+B / Alt+F"]) {
        expect(names).toContain(k);
      }
      for (const w of [40, 80, 160]) {
        const rows = shortcutsPanelRows(w);
        expect(rows.length).toBeLessThanOrEqual(8);
        expect(rows.join("\n")).toContain("Shift+drag");
      }
      const wide = shortcutsPanelRows(160).join("\n");
      expect(wide).toContain("Ctrl+R");
      expect(wide).toContain("Ctrl+G");
      expect(wide).toContain("@");
      expect(KEY_ROWS.map(([, d]) => d).join(" ")).toContain("Esc");
    });
  });

  describe("queued prompts (UX2-I07)", () => {
    it("typed-ahead prompts show dim above the composer and run in order", async () => {
      const { app: a, client } = make([
        { text: "one", delayMs: 100 },
        { text: "two", delayMs: 20 },
        { text: "three", delayMs: 20 },
      ]);
      await a.init();
      const first = a.runTurn("first");
      const second = a.runTurn("second prompt\nwith a second line");
      const third = a.runTurn("third");
      const live = frame(a);
      expect(live).toContain("Queued: second prompt …");
      expect(live).toContain("Queued: third");
      expect(live.indexOf("Queued: second")).toBeLessThan(live.indexOf("Queued: third"));
      expect(live.indexOf("Queued: third")).toBeLessThan(live.indexOf("╭"));
      await Promise.all([first, second, third]);
      expect(client.requests).toHaveLength(3);
      expect(a.getState().queuedPrompts).toEqual([]);
      expect(frame(a)).not.toContain("Queued:");
    });

    it("Up on an empty prompt takes the newest queued prompt back to edit", async () => {
      const { app: a } = make([{ text: "slow", delayMs: 100 }, { text: "ok" }]);
      await a.init();
      const first = a.runTurn("first");
      void a.runTurn("keep");
      void a.runTurn("edit me");
      a.handleInput(key("up"));
      expect(a.getState().composer.buffer).toBe("edit me");
      expect(a.getState().queuedPrompts).toEqual(["keep"]);
      await first;
    });

    it("Esc always interrupts the running turn, even with prompts queued", async () => {
      const { app: a } = make([{ text: "slow", delayMs: 100 }, { text: "ok" }]);
      await a.init();
      const first = a.runTurn("first");
      void a.runTurn("queued one");
      a.handleInput(key("escape"));
      expect(a.getState().interrupting).toBe(true);
      // The queued prompt is not pulled into the composer by Esc (Up does that).
      expect(a.getState().composer.buffer).toBe("");
      await first;
    });
  });

  describe("@file mentions (UX2-I05)", () => {
    async function project() {
      await fs.mkdir(path.join(tmpDir, "src", "deep"), { recursive: true });
      await fs.mkdir(path.join(tmpDir, "node_modules", "pkg"), { recursive: true });
      await fs.mkdir(path.join(tmpDir, "out"), { recursive: true });
      await fs.writeFile(path.join(tmpDir, "src", "app.ts"), "export {};\n");
      await fs.writeFile(path.join(tmpDir, "src", "deep", "readme.md"), "# hi\n");
      await fs.writeFile(path.join(tmpDir, "README.md"), "# top\n");
      await fs.writeFile(path.join(tmpDir, "node_modules", "pkg", "index.js"), "x");
      await fs.writeFile(path.join(tmpDir, "out", "bundle.js"), "x");
      await fs.writeFile(path.join(tmpDir, "secret.log"), "x");
      await fs.writeFile(path.join(tmpDir, ".gitignore"), "out/\n*.log\n");
    }

    it("the index skips ignored files and node_modules, and finds files by fuzzy text", async () => {
      await project();
      const files = walkFiles(tmpDir);
      expect(files).toContain("src/app.ts");
      expect(files).not.toContain("out/bundle.js");
      expect(files).not.toContain("secret.log");
      expect(files.some((f) => f.startsWith("node_modules"))).toBe(false);
      const index = new FileIndex(tmpDir);
      await index.start();
      expect(index.ready).toBe(true);
      expect(index.search("sapp")[0]).toBe("src/app.ts");
      expect(index.search("readme")[0]).toBe("README.md");
      expect(index.search("zzzz")).toEqual([]);
      expect(index.search("", 3)).toHaveLength(3);
    });

    it("caps the index", async () => {
      await project();
      expect(walkFiles(tmpDir, 2)).toHaveLength(2);
      const small = new FileIndex(tmpDir, 3);
      await small.start();
      expect(small.size).toBeLessThanOrEqual(3);
    });

    it("gitignore rules: dirs, globs, anchors and negation", () => {
      const dir = gitignoreRule("build/");
      expect(dir?.test("build", true)).toBe(true);
      expect(dir?.test("build", false)).toBe(false);
      expect(dir?.test("a/build", true)).toBe(true);
      expect(gitignoreRule("*.log")?.test("a/b/c.log", false)).toBe(true);
      expect(gitignoreRule("/root.txt")?.test("a/root.txt", false)).toBe(false);
      expect(gitignoreRule("/root.txt")?.test("root.txt", false)).toBe(true);
      expect(gitignoreRule("!keep.log")?.negate).toBe(true);
      expect(gitignoreRule("# comment")).toBeUndefined();
    });

    it("fuzzy scoring prefers file-name hits and shorter paths", () => {
      expect(fuzzyScore("app", "src/app.ts")).toBeGreaterThan(fuzzyScore("app", "src/a/p/p.ts"));
      expect(fuzzyScore("xyz", "src/app.ts")).toBe(-1);
      expect(fuzzyScore("app", "app.ts")).toBeGreaterThan(fuzzyScore("app", "src/lib/app.ts"));
    });

    it("finds the @token under the cursor, only at a word start", () => {
      expect(mentionAt("look at @src/ap", 15)).toEqual({ start: 8, query: "src/ap" });
      expect(mentionAt("mail me@x.com", 13)).toBeUndefined();
      expect(mentionAt("@a b", 4)).toBeUndefined();
      expect(mentionAt("hi", 2)).toBeUndefined();
    });

    it("the prompt names the files that exist, once, and never reads them in", async () => {
      await project();
      expect(mentionedFiles("see @src/app.ts, @src/app.ts and @nope.ts @../x", tmpDir)).toEqual([
        "src/app.ts",
      ]);
      expect(withMentionNote("fix @src/app.ts", tmpDir)).toBe(
        "Referenced files: src/app.ts\n\nfix @src/app.ts",
      );
      expect(withMentionNote("no mention here", tmpDir)).toBe("no mention here");
      await fs.writeFile(path.join(tmpDir, "big.txt"), "x".repeat(300_000));
      expect(withMentionNote("@big.txt", tmpDir)).toContain("large: big.txt");
    });

    it("submitting a prompt with @files tells the model which files", async () => {
      await project();
      const { app: a, client } = make([{ text: "ok" }]);
      await a.init();
      for (const c of "check @src/app.ts") a.handleInput(ch(c));
      a.handleInput(key("enter"));
      await until(() => client.requests.length === 1);
      expect(JSON.stringify(client.requests[0]?.messages)).toContain(
        "Referenced files: src/app.ts",
      );
      // The history keeps what was typed.
      expect(a.getState().composer.history.at(-1)).toBe("check @src/app.ts");
    });

    it("typing @ opens the file list; Tab inserts the path with a space", async () => {
      await project();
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
      for (const c of "open @sap") a.handleInput(ch(c));
      const fileIndex = (a as unknown as { fileIndex: FileIndex }).fileIndex;
      await until(() => fileIndex.ready);
      a.handleInput(ch("p"));
      const popup = a.getState().autocomplete;
      expect(popup?.kind).toBe("file");
      expect(popup?.items[0]?.command).toBe("src/app.ts");
      expect(text(buildFrame(a.getState(), a.renderContext()).live)).toContain("src/app.ts");
      a.handleInput(key("tab"));
      expect(a.getState().composer.buffer).toBe("open @src/app.ts ");
      expect(a.getState().autocomplete).toBeNull();
      // The mention is drawn in its own style.
      const live = buildFrame(a.getState(), a.renderContext()).live.flat();
      expect(live.find((s) => s.text === "@src/app.ts")?.style).toBe("accent.secondary");
    });

    it("Esc closes the file list without touching the text", async () => {
      await project();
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
      for (const c of "@src") a.handleInput(ch(c));
      const fileIndex = (a as unknown as { fileIndex: FileIndex }).fileIndex;
      await until(() => fileIndex.ready);
      a.handleInput(ch("/"));
      expect(a.getState().autocomplete?.kind).toBe("file");
      a.handleInput(key("escape"));
      expect(a.getState().autocomplete).toBeNull();
      expect(a.getState().composer.buffer).toBe("@src/");
    });
  });

  describe("external editor (UX2-I03)", () => {
    it("resolves $VISUAL, then $EDITOR, then notepad on Windows only", () => {
      expect(resolveEditor({ VISUAL: "vim", EDITOR: "nano" }, "linux")).toEqual(["vim"]);
      expect(resolveEditor({ EDITOR: "code --wait" }, "linux")).toEqual(["code", "--wait"]);
      expect(resolveEditor({}, "win32")).toEqual(["notepad"]);
      expect(resolveEditor({}, "linux")).toBeUndefined();
      expect(resolveEditor({ VISUAL: "  " }, "linux")).toBeUndefined();
      expect(splitCommand('"C:\\Program Files\\x\\ed.exe" -w')).toEqual([
        "C:\\Program Files\\x\\ed.exe",
        "-w",
      ]);
    });

    it("says so in one line when no editor is set", async () => {
      const res = await editInExternalEditor("hi", { env: {}, platform: "linux" });
      expect(res).toEqual({ ok: false, error: NO_EDITOR_MESSAGE });
      expect(NO_EDITOR_MESSAGE).not.toContain("\n");
    });

    async function fakeEditor(body: string): Promise<string> {
      const script = path.join(tmpDir, "editor.cjs");
      await fs.writeFile(script, body);
      return `"${process.execPath}" "${script}"`;
    }

    it("hands over a temp file with the prompt and reads back what was saved", async () => {
      const editor = await fakeEditor(
        `const fs=require("fs");const f=process.argv[2];fs.writeFileSync(f,fs.readFileSync(f,"utf8")+"\\nadded line\\n");`,
      );
      const res = await editInExternalEditor("original\nprompt", { env: { VISUAL: editor } });
      expect(res).toEqual({ ok: true, text: "original\nprompt\nadded line" });
    });

    it("reports an editor that fails or cannot start, and leaves no temp file", async () => {
      const failing = await fakeEditor("process.exit(3)");
      const bad = await editInExternalEditor("x", { env: { VISUAL: failing } });
      expect(bad.ok).toBe(false);
      expect(!bad.ok && bad.error).toContain("exited with code 3");
      const missing = await editInExternalEditor("x", {
        env: { VISUAL: "definitely-not-an-editor-xyz" },
      });
      expect(missing.ok).toBe(false);
    });

    it("Ctrl+G puts the edited text back into the composer", async () => {
      const editor = await fakeEditor(
        `const fs=require("fs");fs.writeFileSync(process.argv[2],"rewritten\\nin two lines\\n");`,
      );
      const { app: a } = make([], {}, { VISUAL: editor });
      await a.init();
      for (const c of "draft") a.handleInput(ch(c));
      a.handleInput(ch("g", { ctrl: true }));
      await until(() => a.getState().composer.buffer !== "draft");
      expect(a.getState().composer.buffer).toBe("rewritten\nin two lines");
      expect(a.getState().composer.cursor).toBe("rewritten\nin two lines".length);
    });

    it("Ctrl+G without an editor shows a one-line notice and keeps the draft", async () => {
      const { app: a } = make([], {}, { VISUAL: "", EDITOR: "" });
      await a.init();
      // notepad exists on Windows: only a platform without a fallback has no editor.
      if (process.platform === "win32") return;
      for (const c of "keep") a.handleInput(ch(c));
      a.handleInput(ch("g", { ctrl: true }));
      await until(() => a.getState().notice !== undefined);
      expect(a.getState().notice?.text).toBe(NO_EDITOR_MESSAGE);
      expect(a.getState().composer.buffer).toBe("keep");
    });
  });

  describe("ask_user dialog (UX2-I10)", () => {
    const askCall = (over: Record<string, unknown> = {}) => ({
      id: "q1",
      name: "ask_user",
      args: {
        question: "Which database?",
        options: [{ label: "Postgres", description: "Relational" }, { label: "SQLite" }],
        ...over,
      },
    });
    const toolOutput = (a: InteractiveApp) => {
      const ev = a
        .getState()
        .session.getEvents()
        .find((e) => e.type === "tool.completed" && e.data.name === "ask_user");
      return ev && ev.type === "tool.completed" ? JSON.stringify(ev.data.content) : "";
    };

    it("shows the card, freezes the working timer, notifies, and returns the picked option", async () => {
      const { app: a } = make([{ toolCalls: [askCall()] }, { text: "Done." }], {
        toolRegistry: undefined,
      });
      await a.init();
      const notify = vi.fn();
      a.getRenderer().notify = notify;
      const turn = a.runTurn("set up the db");
      await until(
        () => a.getState().questionPrompt !== null && a.getState().questionPrompt !== undefined,
      );
      expect(notify).toHaveBeenCalledWith("Rylow needs your answer");
      expect(a.getState().pauseStartedAt).toBeDefined();
      const live = frame(a);
      // Plain output: numbered lines, no box.
      expect(live).toContain("Question: Which database?");
      expect(live).toContain("1. Postgres - Relational");
      expect(live).toContain("Waiting for your answer");
      a.handleInput(ch("2"));
      a.handleInput(key("enter"));
      await turn;
      expect(a.getState().questionPrompt).toBeNull();
      expect(a.getState().pauseStartedAt).toBeUndefined();
      expect(toolOutput(a)).toContain("SQLite");
      expect(toolOutput(a)).toContain("answered");
    });

    it("plain mode accepts typed text as the answer", async () => {
      const { app: a } = make([{ toolCalls: [askCall()] }, { text: "Done." }], {
        toolRegistry: undefined,
      });
      await a.init();
      const turn = a.runTurn("go");
      await until(() => Boolean(a.getState().questionPrompt));
      for (const c of "MySQL please") a.handleInput(ch(c));
      a.handleInput(key("enter"));
      await turn;
      expect(toolOutput(a)).toContain("MySQL please");
    });

    it("Esc skips: the tool returns 'skipped' and the turn goes on", async () => {
      const { app: a, client } = make([{ toolCalls: [askCall()] }, { text: "Done." }], {
        toolRegistry: undefined,
      });
      await a.init();
      const turn = a.runTurn("go");
      await until(() => Boolean(a.getState().questionPrompt));
      a.handleInput(key("escape"));
      await turn;
      expect(toolOutput(a)).toContain("skipped");
      expect(client.requests).toHaveLength(2);
      expect(a.getState().isRunning).toBe(false);
    });

    it("an interrupt while asking skips the question and stops the turn", async () => {
      const { app: a } = make([{ toolCalls: [askCall()] }, { text: "Done." }], {
        toolRegistry: undefined,
      });
      await a.init();
      const turn = a.runTurn("go");
      await until(() => Boolean(a.getState().questionPrompt));
      a.handleInput(ch("c", { ctrl: true }));
      await turn;
      expect(a.getState().questionPrompt).toBeNull();
      expect(a.getState().isRunning).toBe(false);
    });

    it("renders the boxed card with an Other row on a live terminal", async () => {
      const { io } = createMockIo(100, 30);
      Object.assign(io.stdout, { isTTY: true });
      app = new InteractiveApp({
        workspaceRoot: tmpDir,
        modelClient: new ScriptedClient([{ toolCalls: [askCall()] }, { text: "Done." }]),
        model: "mock/echo",
        trusted: true,
        io,
        processEvents: new EventEmitter(),
      });
      const a = app;
      await a.init();
      const turn = a.runTurn("go");
      await until(() => Boolean(a.getState().questionPrompt));
      const live = frame(a);
      expect(live).toContain("Question");
      expect(live).toContain("╭");
      expect(live).toContain("3. Other: type your answer");
      a.handleInput(ch("3"));
      for (const c of "Mongo") a.handleInput(ch(c));
      expect(frame(a)).toContain("Other: Mongo");
      a.handleInput(key("enter"));
      await turn;
      expect(toolOutput(a)).toContain("Mongo");
    });

    it("an approval waiting also asks the terminal for attention", async () => {
      const client = new ScriptedClient([
        { toolCalls: [{ id: "w1", name: "write_file", args: { path: "a.txt", content: "x" } }] },
        { text: "Done." },
      ]);
      const { io } = createMockIo(100, 30);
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
      });
      const a = app;
      await a.init();
      const notify = vi.fn();
      a.getRenderer().notify = notify;
      const turn = a.runTurn("write");
      await until(() => a.getState().approvalPrompt !== null);
      expect(notify).toHaveBeenCalledWith("Rylow needs approval");
      a.handleInput(key("escape"));
      await turn;
    });
  });

  describe("history and drafts in the app (UX2-I06, UX2-I04)", () => {
    it("a multi-line prompt is kept whole in the history file and the Up list", async () => {
      const { app: a } = make([{ text: "ok" }]);
      await a.init();
      for (const c of "line one") a.handleInput(ch(c));
      a.handleInput(key("enter", { shift: true }, "\n"));
      for (const c of "line two") a.handleInput(ch(c));
      a.handleInput(key("enter"));
      await until(() =>
        a
          .getState()
          .session.getEvents()
          .some((e) => e.type === "user.message"),
      );
      expect(a.getState().composer.history.at(-1)).toBe("line one\nline two");
      const raw = await fs.readFile(path.join(home, "history.jsonl"), "utf8");
      expect(JSON.parse(raw.trim().split("\n").at(-1) ?? "{}").text).toBe("line one\nline two");
      a.handleInput(key("up"));
      expect(a.getState().composer.buffer).toBe("line one\nline two");
    });

    it("Ctrl+R searches the history; the search row sits above the composer", async () => {
      const { app: a } = make();
      await a.init();
      a.getState().composer.history = ["fix the bug", "write docs"];
      a.handleInput(ch("r", { ctrl: true }));
      for (const c of "fix") a.handleInput(ch(c));
      const live = frame(a);
      expect(live).toContain("search: fix");
      expect(live.indexOf("search: fix")).toBeLessThan(live.indexOf("╭"));
      expect(a.getState().composer.buffer).toBe("fix the bug");
      a.handleInput(key("escape"));
      expect(a.getState().composer.buffer).toBe("");
      expect(frame(a)).not.toContain("search:");
    });

    it("Ctrl+C clears the draft and Up brings it back", async () => {
      const { app: a } = make();
      await a.init();
      for (const c of "precious draft") a.handleInput(ch(c));
      a.handleInput(ch("c", { ctrl: true }));
      expect(a.getState().composer.buffer).toBe("");
      a.handleInput(key("up"));
      expect(a.getState().composer.buffer).toBe("precious draft");
    });

    it("Esc Esc clears the draft within 500 ms (fake clock)", async () => {
      let now = 10_000;
      const { app: a } = make([], { clock: () => now });
      await a.init();
      for (const c of "oops") a.handleInput(ch(c));
      a.handleInput(key("escape"));
      now += 200;
      a.handleInput(key("escape"));
      expect(a.getState().composer.buffer).toBe("");
      a.handleInput(ch("z", { ctrl: true }));
      expect(a.getState().composer.buffer).toBe("oops");
    });
  });

  describe("pasting in the app (UX2-I02)", () => {
    it("a big paste is a chip; the full text is sent; a multi-line paste never submits", async () => {
      const { app: a, client } = make([{ text: "ok" }]);
      await a.init();
      const big = Array.from({ length: 300 }, (_, i) => `row ${i}`).join("\n");
      a.handleInput({ type: "paste", text: big });
      expect(a.getState().composer.buffer).toBe("[Pasted text #1 · 300 lines]");
      expect(client.requests).toHaveLength(0);
      expect(frame(a)).toContain("[Pasted text #1 · 300 lines]");
      a.handleInput(key("enter"));
      await until(() => client.requests.length === 1);
      expect(JSON.stringify(client.requests[0]?.messages)).toContain("row 299");
    });

    it("bidi and zero-width characters are removed from what is sent", async () => {
      const { app: a, client } = make([{ text: "ok" }]);
      await a.init();
      for (const c of "run\u202E it\u200B now") a.handleInput(ch(c));
      a.handleInput(key("enter"));
      await until(() => client.requests.length === 1);
      const sent = JSON.stringify(client.requests[0]?.messages);
      expect(sent).toContain("run it now");
      expect(sent).not.toContain("\\u202e");
      expect(sent).not.toContain("\\u200b");
    });
  });

  describe("shell mode (UX2-I05)", () => {
    it("'!' on an empty prompt switches the prompt symbol; the command still goes out with '!'", async () => {
      const { app: a } = make();
      await a.init();
      a.handleInput(ch("!"));
      const live = buildFrame(a.getState(), a.renderContext()).live.flat();
      expect(live.find((s) => s.text === "! ")?.style).toBe("warning");
      expect(text([live])).toContain("Run a shell command");
    });
  });
});

describe("ask_user card summary (UX2-I10)", () => {
  it("the finished card says what was chosen, or that it was skipped", async () => {
    const { describeToolResult } = await import("../src/interactive/tool-feedback.js");
    expect(
      describeToolResult("ask_user", JSON.stringify({ status: "answered", answers: ["SQLite"] })),
    ).toEqual({ summary: "SQLite" });
    expect(
      describeToolResult("ask_user", JSON.stringify({ status: "skipped", answers: [] })),
    ).toEqual({ summary: "skipped" });
  });
});

describe("approval card keys (UX2-INT-03)", () => {
  let dir: string;
  let homeDir: string;
  let running: InteractiveApp | undefined;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-appr-"));
    homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-appr-home-"));
    vi.stubEnv("RYLOW_HOME", homeDir);
    await fs.writeFile(
      path.join(homeDir, "settings.json"),
      JSON.stringify({ checks: { verifyAfterEdit: false } }),
    );
  });
  afterEach(async () => {
    running?.exit(0);
    running = undefined;
    vi.unstubAllEnvs();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    await fs.rm(homeDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  it("Up/Down move the highlight, it survives between key presses, and Enter takes it", async () => {
    const { io } = createMockIo(100, 30);
    running = new InteractiveApp({
      workspaceRoot: dir,
      modelClient: new ScriptedClient([
        {
          toolCalls: [
            {
              id: "s1",
              name: "shell",
              args: { command: "npm test", description: "Run the tests" },
            },
          ],
        },
        { text: "ok" },
      ]),
      model: "mock/echo",
      toolRegistry: createDefaultToolRegistry(),
      mode: "ask",
      trusted: true,
      io,
      processEvents: new EventEmitter(),
    });
    await running.init();
    const turn = running.runTurn("run tests");
    await until(() => running?.getState().approvalPrompt != null);
    running.handleInput(key("down"));
    running.handleInput(key("down"));
    expect(running.getState().approvalPrompt?.selected).toBe(2);
    running.handleInput(key("up"));
    expect(running.getState().approvalPrompt?.selected).toBe(1);
    // The card draws the pointer on the highlighted option.
    const live = text(buildFrame(running.getState(), running.renderContext()).live);
    expect(live).toMatch(/❯ 2\./);
    running.handleInput(key("escape"));
    await turn;
  });
});
