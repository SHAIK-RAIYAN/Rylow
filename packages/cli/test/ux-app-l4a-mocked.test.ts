import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InteractiveApp } from "../src/interactive/app.js";
import { createDefaultToolRegistry } from "../src/interactive/tools.js";
import { createRuntime } from "../src/runtime/bootstrap.js";
import { createMockIo, ScriptedClient } from "./helpers/app-harness.js";
import { choose, ctrlC, press, until, waitSelector } from "./helpers/wizard-driver.js";

const gate = vi.hoisted(() => ({
  entered: false,
  release: undefined as (() => void) | undefined,
  throwNext: undefined as Error | undefined,
}));

vi.mock("@rylow/tools", async (orig) => {
  const mod = await orig<typeof import("@rylow/tools")>();
  return {
    ...mod,
    // A slow diff preview: the test interrupts the turn while it is being computed.
    previewChange: async () => {
      gate.entered = true;
      await new Promise<void>((r) => {
        gate.release = r;
      });
      return "--- a\n+++ b\n@@\n-old\n+new";
    },
  };
});

vi.mock("@rylow/core", async (orig) => {
  const mod = await orig<typeof import("@rylow/core")>();
  return {
    ...mod,
    runAgent: (...args: Parameters<typeof mod.runAgent>) => {
      if (gate.throwNext) {
        const err = gate.throwNext;
        gate.throwNext = undefined;
        return Promise.reject(err);
      }
      return mod.runAgent(...args);
    },
  };
});

const noOllama = (async () => {
  throw new Error("ECONNREFUSED");
}) as unknown as typeof fetch;

describe("L4a with mocked internals", () => {
  let tmpDir: string;
  let home: string;
  let app: InteractiveApp | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-l4am-"));
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-l4am-home-"));
    vi.stubEnv("RYLOW_HOME", home);
    gate.entered = false;
    gate.release = undefined;
    gate.throwNext = undefined;
  });
  afterEach(async () => {
    app?.exit(0);
    app = undefined;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
    await fs.rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 });
  });

  function make(opts: Partial<ConstructorParameters<typeof InteractiveApp>[0]> = {}) {
    const { io } = createMockIo(100, 30);
    app = new InteractiveApp({
      workspaceRoot: tmpDir,
      modelClient: new ScriptedClient([
        { toolCalls: [{ id: "e1", name: "write_file", args: { path: "a.txt", content: "new" } }] },
      ]),
      model: "mock/echo",
      toolRegistry: createDefaultToolRegistry(),
      mode: "ask",
      trusted: true,
      io,
      plain: true,
      processEvents: new EventEmitter(),
      ...opts,
    });
    return app;
  }

  it("an interrupt during the diff preview leaves no stale approval card (CLI-INTERACTIVE-07)", async () => {
    await fs.writeFile(path.join(tmpDir, "a.txt"), "old");
    const a = make();
    await a.init();
    const turn = a.runTurn("edit it");
    await until(() => gate.entered);
    a.handleInput({
      type: "key",
      key: "char",
      text: "c",
      ctrl: true,
      alt: false,
      shift: false,
      meta: false,
      kind: "press",
    } as never);
    gate.release?.();
    await turn;
    await new Promise((r) => setTimeout(r, 30));
    expect(a.getState().approvalPrompt).toBeNull();
    expect(a.getState().isRunning).toBe(false);
    expect(await fs.readFile(path.join(tmpDir, "a.txt"), "utf8")).toBe("old");
  });

  it("RYLOW_DEBUG=1 writes the redacted error to a log file, never to the live terminal (CROSS-CUTTING-17)", async () => {
    vi.stubEnv("RYLOW_DEBUG", "1");
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    gate.throwNext = new Error("boom with key sk-proj-abcdefghijklmnopqrstuvwxyz123456");
    const a = make();
    await a.init();
    await a.runTurn("go");
    expect(spy).not.toHaveBeenCalled();
    const log = await fs.readFile(path.join(home, "debug.log"), "utf8");
    expect(log).toContain("boom with key");
    expect(log).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz123456");
    const screen = a
      .getState()
      .committedLines.map((l) => l.map((s) => s.text).join(""))
      .join("\n");
    expect(screen).toContain("✗ boom with key");
    expect(screen).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz123456");
  });

  it("plain DEBUG=1 alone no longer dumps anything (CROSS-CUTTING-17)", async () => {
    vi.stubEnv("DEBUG", "1");
    vi.stubEnv("RYLOW_DEBUG", "");
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    gate.throwNext = new Error("boom");
    const a = make();
    await a.init();
    await a.runTurn("go");
    expect(spy).not.toHaveBeenCalled();
    await expect(fs.access(path.join(home, "debug.log"))).rejects.toThrow();
  });

  describe("workspace trust prompt (CLI-INTERACTIVE-12, UX-COPY-35)", () => {
    function tty() {
      const { io } = createMockIo(100, 30);
      Object.assign(io.stdout, { isTTY: true });
      return io;
    }
    async function trustApp() {
      const a = new InteractiveApp({
        workspaceRoot: tmpDir,
        modelClient: new ScriptedClient([]),
        model: "mock/echo",
        io: tty(),
        processEvents: new EventEmitter(),
      });
      app = a;
      void a.start();
      await waitSelector(a, "Trust this folder");
      return a;
    }
    const decided = async () => {
      const rt = await createRuntime({ cwd: tmpDir, fetchFn: noOllama, requireModel: false });
      try {
        return rt.trustDecided;
      } finally {
        await rt.dispose();
      }
    };

    it("explains what each answer does", async () => {
      const a = await trustApp();
      const items = a.getState().selector?.items ?? [];
      expect(items.map((i) => i.id)).toEqual(["no", "yes"]);
      expect(items.find((i) => i.id === "yes")?.description).toContain("MCP servers");
      expect(items.find((i) => i.id === "yes")?.description).toContain(".rylow settings");
      expect(items.find((i) => i.id === "no")?.description).toContain("Ask before every edit");
    });

    it("Esc or Ctrl+C records nothing: the folder is asked about again next time", async () => {
      const a = await trustApp();
      press(a, "escape");
      await until(() => a.getState().selector === null || a.getState().selector === undefined);
      await new Promise((r) => setTimeout(r, 50));
      expect(
        a
          .getState()
          .committedLines.map((l) => l.map((s) => s.text).join(""))
          .join("\n"),
      ).toContain("not trusted");
      expect(await decided()).toBe(false);
      a.exit(0);
      app = undefined;

      const b = await trustApp();
      ctrlC(b);
      await new Promise((r) => setTimeout(r, 50));
      expect(await decided()).toBe(false);
    });

    it("an explicit answer is remembered", async () => {
      const a = await trustApp();
      choose(a, "yes");
      await until(() => a.getState().selector == null);
      await new Promise((r) => setTimeout(r, 100));
      expect(await decided()).toBe(true);
    });
  });

  describe("plain output can still take a key without echoing it (GAP-TUI-INPUT-MODAL-AND-THEMES-24)", () => {
    function plainWith(stdin: object) {
      const { io } = createMockIo(100, 30);
      return new InteractiveApp({
        workspaceRoot: tmpDir,
        modelClient: new ScriptedClient([]),
        model: "mock/echo",
        trusted: true,
        io: { ...io, stdin: stdin as NodeJS.ReadableStream },
        plain: true,
        processEvents: new EventEmitter(),
      });
    }

    it("a real terminal gets a masked prompt with raw mode held only while it is open", async () => {
      const setRawMode = vi.fn();
      const a = plainWith(Object.assign(new EventEmitter(), { isTTY: true, setRawMode }));
      app = a;
      await a.init();
      expect(a.getState().openTextInput).toBeDefined();
      const pending = a.openTextInput("API key", { masked: true });
      expect(setRawMode).toHaveBeenLastCalledWith(true);
      for (const c of "secret-key-123") {
        a.handleInput({
          type: "key",
          key: "char",
          text: c,
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          kind: "press",
        } as never);
      }
      a.handleInput({
        type: "key",
        key: "enter",
        ctrl: false,
        alt: false,
        shift: false,
        meta: false,
        kind: "press",
      } as never);
      await expect(pending).resolves.toBe("secret-key-123");
      expect(setRawMode).toHaveBeenLastCalledWith(false);
    });

    it("piped input has no prompt, so /login never asks for a key on a line that echoes", async () => {
      const a = plainWith(new EventEmitter());
      app = a;
      await a.init();
      expect(a.getState().openTextInput).toBeUndefined();
    });
  });
});
