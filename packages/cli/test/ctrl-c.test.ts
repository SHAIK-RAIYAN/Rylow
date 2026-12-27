import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { PiTuiRenderer } from "@rylow/tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import { createMockIo, ScriptedClient } from "./helpers/app-harness.js";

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
const esc = { ...ctrlC, key: "escape", text: undefined, ctrl: false } as const;

async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("Ctrl+C / Esc never deadlock; terminal always restored (P05-T08)", () => {
  let tmpDir: string;
  let app: InteractiveApp | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-ctrlc-"));
  });

  afterEach(async () => {
    app?.exit(0);
    app = undefined;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function makeApp(processEvents?: EventEmitter): InteractiveApp {
    const client = new ScriptedClient([
      { toolCalls: [{ id: "w1", name: "write_file", args: { path: "a.txt", content: "x" } }] },
    ]);
    const { io } = createMockIo();
    app = new InteractiveApp({
      workspaceRoot: tmpDir,
      modelClient: client,
      model: "mock/echo",
      toolRegistry: createDefaultToolRegistry(),
      mode: "ask",
      trusted: true,
      io,
      plain: true,
      processEvents,
    });
    return app;
  }

  it("Ctrl+C during an approval settles the turn; exit needs two more presses with a warning between", async () => {
    const a = makeApp(new EventEmitter());
    const started = a.start();
    await until(() => Boolean(a.getState()));
    const turn = a.runTurn("write a file");
    await until(() => a.getState().approvalPrompt !== null);

    const t0 = Date.now();
    a.handleInput(ctrlC);
    await turn;
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(a.getState().isRunning).toBe(false);
    expect(a.getState().approvalPrompt).toBeNull();

    // The press that interrupted did not arm the exit: this one only warns.
    a.handleInput(ctrlC);
    expect(a.getState().notice?.text).toBe("Press Ctrl+C again to exit");
    expect((a as unknown as { isExiting: boolean }).isExiting).toBe(false);
    a.handleInput(ctrlC);
    await expect(started).resolves.toBe(130);
  });

  it("Esc denies an approval and interrupts, but never exits", async () => {
    const a = makeApp(new EventEmitter());
    await a.init();
    const turn = a.runTurn("write a file");
    await until(() => a.getState().approvalPrompt !== null);
    a.handleInput(esc);
    await turn;
    a.handleInput(esc);
    a.handleInput(esc);
    expect(a.getState().isRunning).toBe(false);
    expect((a as unknown as { isExiting: boolean }).isExiting).toBe(false);
  });

  it("Ctrl+C with text clears the composer before it can exit", async () => {
    const a = makeApp(new EventEmitter());
    await a.init();
    a.getState().composer.buffer = "draft";
    a.getState().composer.cursor = 5;
    a.handleInput(ctrlC);
    expect(a.getState().composer.buffer).toBe("");
    expect((a as unknown as { isExiting: boolean }).isExiting).toBe(false);
  });

  it("an unhandled rejection restores the terminal (raw mode off) and exits with 1", async () => {
    const events = new EventEmitter();
    const setRawMode = vi.fn();
    const stdin = Object.assign(new EventEmitter(), {
      setRawMode,
      resume: vi.fn(),
      pause: vi.fn(),
      setEncoding: vi.fn(),
    });
    let written = "";
    let errors = "";
    app = new InteractiveApp({
      workspaceRoot: tmpDir,
      modelClient: new ScriptedClient([]),
      model: "mock/echo",
      trusted: true,
      io: {
        stdin: stdin as unknown as NodeJS.ReadableStream,
        stdout: {
          write: (s: string) => {
            written += s;
            return true;
          },
          columns: 80,
          rows: 24,
          isTTY: true,
        },
        stderr: {
          write: (s: string) => {
            errors += s;
            return true;
          },
        },
        env: { RYLOW_TEST_TTY: "1", NO_COLOR: "1" },
      },
      processEvents: events,
    });
    const started = app.start();
    await until(() => app?.getRenderer() instanceof PiTuiRenderer);
    // Startup prompts (folder trust) are not answered; the crash must still restore.
    expect(setRawMode).toHaveBeenCalledWith(true);
    const previousExitCode = process.exitCode;
    try {
      events.emit("unhandledRejection", new Error("boom sk-ant-api03-SECRETSECRETSECRET"));
      expect(setRawMode).toHaveBeenLastCalledWith(false);
      expect(written).toContain("\x1b[?25h");
      expect(written).toContain("\x1b[?2004l");
      expect(errors).toContain("boom");
      expect(errors).not.toContain("SECRETSECRETSECRET");
      await expect(started).resolves.toBe(1);
      // Handlers are removed on exit.
      expect(events.listenerCount("unhandledRejection")).toBe(0);
    } finally {
      process.exitCode = previousExitCode;
    }
  });
});
