import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { ToolRegistry } from "@rylow/core";
import type { ContentBlock } from "@rylow/protocol";
import { defineToolContract } from "@rylow/protocol";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { InteractiveApp } from "../src/interactive/app.js";

class ScriptedMockModelClient implements ModelClient {
  private readonly turns: Array<{
    text?: string;
    toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
  }>;
  private currentTurn = 0;

  constructor(
    turns: Array<{
      text?: string;
      toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
    }>,
  ) {
    this.turns = turns;
  }

  async *stream(_req: NormalizedRequest, _signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const turnData = this.turns[this.currentTurn] ?? { text: "Done" };
    this.currentTurn += 1;

    yield { type: "start", model: "mock-model" };

    if (turnData.text) {
      yield { type: "text.delta", text: turnData.text };
    }

    const content: ContentBlock[] = [];
    if (turnData.text) {
      content.push({ type: "text", text: turnData.text });
    }

    if (turnData.toolCalls) {
      for (const tc of turnData.toolCalls) {
        content.push({
          type: "tool_call",
          id: tc.id,
          name: tc.name,
          args: tc.args,
        });
      }
    }

    yield {
      type: "end",
      stopReason: turnData.toolCalls && turnData.toolCalls.length > 0 ? "tool_use" : "end_turn",
      message: {
        role: "assistant",
        content,
      },
    };
  }
}

function createMockIo() {
  let stdoutData = "";
  const stdinEmitter = new EventEmitter() as EventEmitter & {
    setRawMode: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
    resume: ReturnType<typeof vi.fn>;
  };
  stdinEmitter.setRawMode = vi.fn();
  stdinEmitter.pause = vi.fn();
  stdinEmitter.resume = vi.fn();

  const io = {
    stdin: stdinEmitter as unknown as NodeJS.ReadableStream,
    stdout: {
      isTTY: true,
      write: (data: string) => {
        stdoutData += data;
        return true;
      },
      columns: 80,
      rows: 24,
    },
    env: {
      RYLOW_TEST_TTY: "1",
      NO_COLOR: "1",
    },
  };

  return {
    io,
    stdinEmitter,
    getStdout: () => stdoutData,
  };
}

describe("P05-T08: Ctrl+C / Esc cleanup and terminal restoration", () => {
  it("open an approval, send Ctrl+C -> turn settles within 1s, second Ctrl+C resolves start() with 130", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-ctrlc-approval-"));
    try {
      const { io } = createMockIo();

      let executed = false;
      const dangerousTool = defineToolContract({
        name: "dangerous_op",
        description: "Executes a risky operation",
        risk: "R2",
        concurrencySafe: false,
        inputSchema: z.object({ target: z.string() }),
        outputSchema: z.object({ ok: z.boolean() }),
      });

      const registry = new ToolRegistry();
      registry.register({
        contract: dangerousTool,
        execute: async () => {
          executed = true;
          return { ok: true, output: { ok: true } };
        },
      });

      const mockClient = new ScriptedMockModelClient([
        {
          toolCalls: [{ id: "call_1", name: "dangerous_op", args: { target: "prod" } }],
        },
        { text: "Handled interruption." },
      ]);

      const app = new InteractiveApp({
        workspaceRoot: tmpDir,
        modelClient: mockClient,
        toolRegistry: registry,
        mode: "ask",
        io,
        plain: true,
      });

      await app.init();
      const startPromise = app.start();

      const turnPromise = app.runTurn("Do dangerous op");

      // Wait until approval prompt is open
      let retries = 0;
      while (!app.getState().approvalPrompt && retries < 25) {
        await new Promise((r) => setTimeout(r, 20));
        retries++;
      }

      expect(app.getState().approvalPrompt).not.toBeNull();

      // First Ctrl+C: interrupts the approval prompt & turn
      app.handleInput({
        type: "key",
        key: "char",
        text: "c",
        ctrl: true,
        alt: false,
        shift: false,
        meta: false,
        kind: "press",
      });

      // Turn promise must settle within 1 second
      const timeout = new Promise((_, reject) =>
        setTimeout(() => reject(new Error("turnPromise did not settle within 1s")), 1000),
      );
      await expect(Promise.race([turnPromise, timeout])).resolves.not.toThrow();

      expect(executed).toBe(false);

      // Second Ctrl+C within 2s exits with code 130
      app.handleInput({
        type: "key",
        key: "char",
        text: "c",
        ctrl: true,
        alt: false,
        shift: false,
        meta: false,
        kind: "press",
      });

      const exitCode = await startPromise;
      expect(exitCode).toBe(130);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("emit unhandledRejection -> mocked setRawMode was called with false", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-unhandled-rejection-"));
    try {
      const { io, stdinEmitter } = createMockIo();

      const beforeListeners = new Set(process.rawListeners("unhandledRejection"));

      const app = new InteractiveApp({
        workspaceRoot: tmpDir,
        io,
        plain: false,
      });

      await app.init();
      const startPromise = app.start();
      await new Promise((r) => setTimeout(r, 50));

      const afterListeners = process.rawListeners("unhandledRejection");
      const appListener = afterListeners.find((l) => !beforeListeners.has(l));
      expect(appListener).toBeDefined();

      const origStderrWrite = process.stderr.write;
      // biome-ignore lint/suspicious/noExplicitAny: suppress stderr for test
      process.stderr.write = (() => true) as any;
      try {
        (appListener as (err: unknown) => void)(new Error("simulated crash"));
      } finally {
        process.stderr.write = origStderrWrite;
        process.exitCode = 0;
      }

      // Verify mocked setRawMode was called with false
      expect(stdinEmitter.setRawMode).toHaveBeenCalledWith(false);

      app.exit(0);
      await startPromise;
    } finally {
      await new Promise((r) => setTimeout(r, 50));
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});
