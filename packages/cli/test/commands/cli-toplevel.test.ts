import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../../src/args.js";
import { type CliIO, runCli, runCliSafely } from "../../src/cli.js";
import { describeFatal, reportFatal } from "../../src/fatal.js";
import { InteractiveApp } from "../../src/interactive/app.js";
import { createDefaultToolRegistry } from "../../src/interactive/tools.js";
import { updateUserSettings } from "../../src/runtime/settings-io.js";
import { createMockIo, ScriptedClient } from "../helpers/app-harness.js";

function capture() {
  let out = "";
  let err = "";
  const io = {
    stdout: {
      write: (s: string) => {
        out += s;
        return true;
      },
    },
    stderr: {
      write: (s: string) => {
        err += s;
        return true;
      },
    },
  } as unknown as CliIO;
  return { io, out: () => out, err: () => err };
}

describe("top-level error handler (P13)", () => {
  it("describeFatal is one redacted line without a stack", async () => {
    const e = new Error("boom sk-ant-api03-SECRETSECRETSECRET\n    at secret (file.js:1:1)");
    const line = await describeFatal(e);
    expect(line).toContain("boom");
    expect(line).not.toContain("SECRETSECRETSECRET");
    expect(line).not.toContain("\n");
    expect(line).not.toContain("file.js");
  });

  it("reportFatal exits 1, restores a TTY, and shows the stack only with RYLOW_DEBUG=1", async () => {
    const c = capture();
    const tty = {
      ...(c.io as object),
      stdout: {
        isTTY: true,
        write: (s: string) => {
          c.io.stdout?.write(s);
          return true;
        },
      },
    } as unknown as CliIO;
    const code = await reportFatal(new Error("kaput"), tty);
    expect(code).toBe(1);
    expect(c.out()).toContain("\x1b[?25h");
    expect(c.out()).toContain("\x1b[?1049l");
    expect(c.err()).toContain("Error: kaput");
    expect(c.err()).not.toContain("    at ");

    const dbg = capture();
    await reportFatal(new Error("kaput"), { ...dbg.io, env: { RYLOW_DEBUG: "1" } });
    expect(dbg.err()).toContain("    at ");
  });

  it("runCliSafely never rejects when something escapes runCli", async () => {
    const c = capture();
    // A stdout whose write throws makes runCli reject on --version.
    const hostile = {
      ...c.io,
      stdout: {
        write: () => {
          throw new Error("EPIPE sk-ant-api03-SECRETSECRETSECRET");
        },
      },
    } as unknown as CliIO;
    await expect(runCli(["--version"], hostile)).rejects.toThrow("EPIPE");
    const code = await runCliSafely(["--version"], hostile);
    expect(code).toBe(1);
    expect(c.err()).toContain("Error: EPIPE");
    expect(c.err()).not.toContain("SECRETSECRET");
  });
});

describe("rylow run flags (P13)", () => {
  it("rejects an invalid --mode with exit 2", async () => {
    const c = capture();
    const code = await runCli(["run", "--mode", "turbo", "hello"], c.io);
    expect(code).toBe(2);
    expect(c.err()).toContain("invalid --mode 'turbo'");
    expect(c.err()).toContain("plan, ask, auto-edit, auto, yolo");
  });

  it("--stdin from a terminal is a clear error, not a hang", async () => {
    const c = capture();
    const tty = Object.assign(new EventEmitter(), {
      isTTY: true,
    }) as unknown as NodeJS.ReadableStream;
    const code = await runCli(["run", "--stdin", "summarize"], { ...c.io, stdin: tty });
    expect(code).toBe(2);
    expect(c.err()).toContain("--stdin needs piped input");
  });

  it("--stdin text reaches the prompt (it is not rejected as missing)", async () => {
    const c = capture();
    vi.stubEnv("RYLOW_HOME", await fs.mkdtemp(path.join(os.tmpdir(), "rylow-stdin-")));
    // No prompt argument at all: only the piped text. With no model configured the run
    // stops at "No model configured", not at "missing required prompt".
    const code = await runCli(["run", "--stdin"], {
      ...c.io,
      stdin: Readable.from(["explain this file"]) as unknown as NodeJS.ReadableStream,
    });
    vi.unstubAllEnvs();
    expect(c.err()).not.toContain("missing required prompt");
    expect(code).toBe(2);
  });

  it("--stream is a boolean flag and does not swallow the prompt", () => {
    const p = parseArgs(["run", "--json", "--stream", "fix the bug"]);
    expect(p.flags.stream).toBe(true);
    expect(p.positionals).toEqual(["fix the bug"]);
  });
});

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

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("update notice (P13)", () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-upd-"));
    vi.stubEnv("RYLOW_HOME", path.join(tmp, "home"));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(tmp, { recursive: true, force: true });
  });

  function make(updateCheck: InteractiveApp["options"]["updateCheck"]) {
    const { io } = createMockIo();
    return new InteractiveApp({
      workspaceRoot: tmp,
      modelClient: new ScriptedClient([]),
      model: "mock/echo",
      toolRegistry: createDefaultToolRegistry(),
      mode: "ask",
      trusted: true,
      io,
      plain: true,
      processEvents: new EventEmitter(),
      updateCheck,
    });
  }

  it("shows one dim line when a newer version exists, without blocking start", async () => {
    const check = vi.fn(async () => ({
      updateAvailable: true,
      currentVersion: "0.2.0",
      latestVersion: "0.3.0",
    }));
    const app = make(check);
    const started = app.start();
    await until(() => Boolean(app.getState()?.notice));
    expect(app.getState().notice?.text).toBe('Update available 0.2.0 → 0.3.0 · run "rylow update"');
    app.handleInput(ctrlC);
    app.handleInput(ctrlC);
    await started;
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("respects update.checkOnStartup=false", async () => {
    await updateUserSettings({ update: { checkOnStartup: false } });
    const check = vi.fn(async () => ({
      updateAvailable: true,
      currentVersion: "0.2.0",
      latestVersion: "0.3.0",
    }));
    const app = make(check);
    const started = app.start();
    await until(() => Boolean(app.getState()));
    await new Promise((r) => setTimeout(r, 50));
    expect(check).not.toHaveBeenCalled();
    app.handleInput(ctrlC);
    app.handleInput(ctrlC);
    await started;
  });

  it("a failing check is silent", async () => {
    const app = make(async () => {
      throw new Error("offline");
    });
    const started = app.start();
    await until(() => Boolean(app.getState()));
    await new Promise((r) => setTimeout(r, 30));
    expect(app.getState().notice).toBeUndefined();
    app.handleInput(ctrlC);
    app.handleInput(ctrlC);
    await started;
  });
});

describe("headless failures and untrusted folders (P13)", () => {
  async function risky() {
    const { ToolRegistry } = await import("@rylow/core");
    const { defineToolContract } = await import("@rylow/protocol");
    const { z } = await import("zod");
    const registry = new ToolRegistry();
    registry.register({
      contract: defineToolContract({
        name: "restart_service",
        description: "Restarts a service",
        inputSchema: z.object({ service: z.string() }),
        outputSchema: z.object({ ok: z.boolean() }),
        risk: "R2",
        concurrencySafe: false,
      }),
      execute: async () => ({ ok: true, output: { ok: true } }),
    });
    return registry;
  }

  it("tells the user exactly what to do in an untrusted folder", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-untrusted-"));
    vi.stubEnv("RYLOW_HOME", path.join(dir, "home"));
    try {
      const { runHeadless } = await import("../../src/headless/runner.js");
      const c = capture();
      const res = await runHeadless({
        prompt: "restart",
        workspaceRoot: dir,
        modelClient: new ScriptedClient([
          { toolCalls: [{ id: "c1", name: "restart_service", args: { service: "api" } }] },
        ]),
        model: "mock/echo",
        toolRegistry: await risky(),
        mode: "auto",
        yes: false,
        io: c.io as never,
      });
      expect(res.exitCode).toBe(3);
      expect(res.summary).toContain("--yes");
      expect(res.summary).toContain("not trusted");
      expect(res.summary).toContain('run "rylow" in it once and choose Trust');
    } finally {
      vi.unstubAllEnvs();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("a model client that throws gives one redacted line and exit 1, no unhandled rejection", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-crash-"));
    vi.stubEnv("RYLOW_HOME", path.join(dir, "home"));
    try {
      const { runHeadless } = await import("../../src/headless/runner.js");
      const c = capture();
      const res = await runHeadless({
        prompt: "go",
        workspaceRoot: dir,
        modelClient: {
          // biome-ignore lint/correctness/useYield: throws before yielding
          async *stream() {
            throw new TypeError("kaboom sk-ant-api03-SECRETSECRETSECRET");
          },
        },
        model: "mock/echo",
        toolRegistry: await risky(),
        mode: "ask",
        io: c.io as never,
      });
      expect(res.exitCode).toBe(1);
      expect(c.err()).toContain("kaboom");
      expect(c.err()).not.toContain("SECRETSECRET");
      expect(c.err()).not.toContain("    at ");
    } finally {
      vi.unstubAllEnvs();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
