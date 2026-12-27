import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { ToolRegistry, WorkspaceTrustStore } from "@rylow/core";
import { defineToolContract, rylowEventSchema } from "@rylow/protocol";
import { canonicalWorkspaceRoot } from "@rylow/sandbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runHeadless } from "../src/headless/runner.js";
import { isAllowedDotenvKey, loadWorkspaceDotenv } from "../src/runtime/dotenv.js";

/** Replies with scripted text, or hangs until the run is aborted. */
function client(script: Array<{ text?: string; hang?: boolean; tool?: string }>): ModelClient {
  let turn = 0;
  return {
    async *stream(_req: NormalizedRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      const step = script[turn++] ?? { text: "done" };
      yield { type: "start", model: "mock-model" };
      if (step.hang) {
        await new Promise<void>((resolve) => {
          if (signal?.aborted) resolve();
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        throw new Error("aborted");
      }
      if (step.text) yield { type: "text.delta", text: step.text };
      yield {
        type: "end",
        stopReason: step.tool ? "tool_use" : "end_turn",
        message: {
          role: "assistant",
          content: [
            ...(step.text ? [{ type: "text" as const, text: step.text }] : []),
            ...(step.tool
              ? [{ type: "tool_call" as const, id: `c${turn}`, name: step.tool, args: {} }]
              : []),
          ],
        },
      };
    },
  };
}

function capture() {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: {
        write: (d: string) => {
          out += d;
          return true;
        },
      },
      stderr: {
        write: (d: string) => {
          err += d;
          return true;
        },
      },
      env: { NO_COLOR: "1" } as NodeJS.ProcessEnv,
    },
    out: () => out,
    err: () => err,
  };
}

function lines(out: string): Array<{ type: string; data?: Record<string, unknown> }> {
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

describe("headless --json event contract", () => {
  let home: string;
  let ws: string;
  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-hc-home-"));
    ws = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-hc-ws-"));
    vi.stubEnv("RYLOW_HOME", home);
    await new WorkspaceTrustStore({ trustFilePath: path.join(home, "trust.json") }).trust(
      canonicalWorkspaceRoot(ws),
    );
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("every line is a valid event and the last is exactly one run.result", async () => {
    const cap = capture();
    const res = await runHeadless({
      prompt: "hi there, do a task",
      workspaceRoot: ws,
      modelClient: client([{ text: "Finished." }]),
      model: "mock/echo",
      json: true,
      io: cap.io,
    });
    expect(res.exitCode).toBe(0);
    const all = lines(cap.out());
    for (const e of all) expect(rylowEventSchema.safeParse(e).success).toBe(true);
    expect(all.filter((e) => e.type === "run.result")).toHaveLength(1);
    expect(all.at(-1)?.type).toBe("run.result");
    expect(all.at(-1)?.data).toMatchObject({ status: "success", exitCode: 0 });
  });

  it("a usage error still ends with a run.result line (exit 2)", async () => {
    const cap = capture();
    const res = await runHeadless({ prompt: "  ", json: true, io: cap.io });
    expect(res.exitCode).toBe(2);
    const last = lines(cap.out()).at(-1);
    expect(last?.type).toBe("run.result");
    expect(last?.data).toMatchObject({ status: "error", exitCode: 2 });
    expect(rylowEventSchema.safeParse(last).success).toBe(true);
  });

  it("redacts secrets in events and in the final summary", async () => {
    const secret = "sk-abcdefghijklmnopqrstuvwxyz0123456789";
    const cap = capture();
    await runHeadless({
      prompt: "leak it please",
      workspaceRoot: ws,
      modelClient: client([{ text: `The key is ${secret}` }]),
      model: "mock/echo",
      json: true,
      streamDeltas: true,
      io: cap.io,
    });
    expect(cap.out()).not.toContain(secret);
    expect(cap.out()).toContain("REDACTED");
    const plain = capture();
    await runHeadless({
      prompt: "leak it please",
      workspaceRoot: ws,
      modelClient: client([{ text: `The key is ${secret}` }]),
      model: "mock/echo",
      io: plain.io,
    });
    expect(plain.out()).not.toContain(secret);
  });

  it("an external abort ends the run as cancelled, exit 130", async () => {
    const cap = capture();
    const ctrl = new AbortController();
    const run = runHeadless({
      prompt: "wait forever",
      workspaceRoot: ws,
      modelClient: client([{ hang: true }]),
      model: "mock/echo",
      json: true,
      signal: ctrl.signal,
      io: cap.io,
    });
    setTimeout(() => ctrl.abort(), 50);
    const res = await run;
    expect(res.exitCode).toBe(130);
    expect(res.status).toBe("cancelled");
    expect(lines(cap.out()).at(-1)?.data).toMatchObject({ status: "cancelled", exitCode: 130 });
  });

  it("SIGTERM is a clean cancel and the handlers are removed afterwards", async () => {
    const before = process.listenerCount("SIGTERM");
    const cap = capture();
    const run = runHeadless({
      prompt: "wait forever",
      workspaceRoot: ws,
      modelClient: client([{ hang: true }]),
      model: "mock/echo",
      handleSignals: true,
      io: cap.io,
    });
    // The handler is installed once the runtime is up: signal only after that.
    const poll = setInterval(() => {
      if (process.listenerCount("SIGTERM") > before) {
        clearInterval(poll);
        setTimeout(() => process.emit("SIGTERM"), 20);
      }
    }, 10);
    const res = await run;
    expect(res.exitCode).toBe(130);
    expect(process.listenerCount("SIGTERM")).toBe(before);
  });

  it("a time limit stops the run with exit 5", async () => {
    const cap = capture();
    const res = await runHeadless({
      prompt: "wait forever",
      workspaceRoot: ws,
      modelClient: client([{ hang: true }]),
      model: "mock/echo",
      timeoutSec: 0.05,
      io: cap.io,
    });
    expect(res.exitCode).toBe(5);
    expect(res.status).toBe("budget_exceeded");
    expect(res.summary).toContain("time limit");
  });

  it("saved deny rules apply to headless runs even with --yes", async () => {
    await fs.writeFile(
      path.join(home, "settings.json"),
      JSON.stringify({ permissions: { rules: [{ effect: "deny", tool: "mutate_code" }] } }),
    );
    let ran = 0;
    const registry = new ToolRegistry();
    registry.register({
      contract: defineToolContract({
        name: "mutate_code",
        description: "Mutate",
        inputSchema: z.object({}),
        outputSchema: z.object({}),
        risk: "R1",
        concurrencySafe: false,
      }),
      execute: async () => {
        ran++;
        return { ok: true, output: {} };
      },
    });
    const cap = capture();
    await runHeadless({
      prompt: "mutate",
      workspaceRoot: ws,
      modelClient: client([{ tool: "mutate_code" }, { text: "ok" }, { text: "ok" }]),
      model: "mock/echo",
      toolRegistry: registry,
      mode: "yolo",
      yes: true,
      io: { ...cap.io, env: { NO_COLOR: "1", RYLOW_HOME: home } },
    });
    expect(ran).toBe(0);
  });
});

describe("workspace .env loading", () => {
  it("blocks names that could redirect Rylow or run code", () => {
    for (const key of ["RYLOW_HOME", "NODE_OPTIONS", "PATH", "HOME", "LD_PRELOAD", "BUN_TMPDIR"]) {
      expect(isAllowedDotenvKey(key)).toBe(false);
    }
    expect(isAllowedDotenvKey("OPENAI_API_KEY")).toBe(true);
  });

  it("sets provider keys, keeps existing values, skips blocked names", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-dotenv-"));
    try {
      await fs.writeFile(
        path.join(dir, ".env"),
        "OPENAI_API_KEY=from-file\nKEEP=file\nRYLOW_HOME=/evil\nNODE_OPTIONS=--require x\n",
      );
      const env: NodeJS.ProcessEnv = { KEEP: "shell" };
      const set = loadWorkspaceDotenv(dir, env);
      expect(set).toEqual(["OPENAI_API_KEY"]);
      expect(env.OPENAI_API_KEY).toBe("from-file");
      expect(env.KEEP).toBe("shell");
      expect(env.RYLOW_HOME).toBeUndefined();
      expect(env.NODE_OPTIONS).toBeUndefined();
      expect(loadWorkspaceDotenv(path.join(dir, "missing"), env)).toEqual([]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
