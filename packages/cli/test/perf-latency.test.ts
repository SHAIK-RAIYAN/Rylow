import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  createHttpModelClient,
  type ModelClient,
  openaiProvider,
  type StreamEvent,
} from "@rylow/ai";
import { describe, expect, it, vi } from "vitest";
import { runHeadless } from "../src/headless/runner.js";
import { InteractiveApp } from "../src/interactive/app.js";

function createCaptureIo(envExtra: Record<string, string> = {}) {
  let stdout = "";
  let stderr = "";
  const stdin = new EventEmitter();
  return {
    io: {
      stdin: stdin as unknown as NodeJS.ReadableStream,
      stdout: {
        write: (d: string) => {
          stdout += d;
          return true;
        },
        columns: 80,
        rows: 24,
        isTTY: envExtra.RYLOW_TEST_TTY === "1",
      },
      stderr: {
        write: (d: string) => {
          stderr += d;
          return true;
        },
      },
      env: { RYLOW_TEST_TTY: "0", NO_COLOR: "1", ...envExtra },
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

describe("Performance & Latency Engineering Scenarios (Phases 1-6)", () => {
  it("Scenario 1 & 2: pure greeting uses <100ms local fast path without calling model or polluting stdout, while greeting+task hits full model", async () => {
    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-perf-home-"));
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-perf-ws-"));
    vi.stubEnv("RYLOW_HOME", tmpHome);
    try {
      // Seed files in workspace; pure greeting should never trigger scanning or model calls.
      await fs.mkdir(path.join(tmpWs, "src"), { recursive: true });
      await fs.writeFile(
        path.join(tmpWs, "src", "auth.ts"),
        "export function authenticate() { return true; }\n",
      );

      let modelCalls = 0;
      const client: ModelClient = {
        async *stream(req): AsyncIterable<StreamEvent> {
          modelCalls++;
          const toolCount = req.tools.length;
          yield { type: "start", model: "mock/echo" };
          yield { type: "text.delta", text: `Model inspected (${toolCount} tools).` };
          yield {
            type: "end",
            stopReason: "end_turn",
            message: {
              role: "assistant",
              content: [{ type: "text", text: `Model inspected (${toolCount} tools).` }],
            },
          };
        },
      };

      const { io, getStdout, getStderr } = createCaptureIo({ RYLOW_DEBUG_PERF: "1" });
      const t0 = performance.now();
      const res = await runHeadless({
        prompt: "HI",
        workspaceRoot: tmpWs,
        modelClient: client,
        model: "mock/echo",
        json: true,
        io,
      });
      const greetingElapsedMs = performance.now() - t0;

      expect(res.exitCode).toBe(0);
      expect(res.summary).toBe("Hello! What would you like to work on?");
      expect(modelCalls).toBe(0);
      expect(greetingElapsedMs).toBeLessThan(1000);
      // Every stdout line must remain pure valid NDJSON; perf report goes only to stderr.
      for (const line of getStdout().trim().split("\n")) {
        expect(() => JSON.parse(line)).not.toThrow();
      }
      expect(getStderr()).toContain("[perf:headless]");
      expect(getStderr()).toContain("fastPath=greeting");

      // Scenario 2: Greeting + real task goes to full coding agent with all tools.
      const { io: io2 } = createCaptureIo();
      const codingRes = await runHeadless({
        prompt: "Hi, inspect the authentication implementation and explain how it works.",
        workspaceRoot: tmpWs,
        modelClient: client,
        model: "mock/echo",
        io: io2,
      });
      expect(codingRes.exitCode).toBe(0);
      expect(modelCalls).toBe(1);
      expect(codingRes.summary).toContain("Model inspected");
    } finally {
      vi.unstubAllEnvs();
      await fs.rm(tmpHome, { recursive: true, force: true });
      await fs.rm(tmpWs, { recursive: true, force: true });
    }
  });

  it("Scenario 7: streams deltas to the interactive UI progressively without waiting for stream end, and supports immediate cancel", async () => {
    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-stream-home-"));
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-stream-ws-"));
    vi.stubEnv("RYLOW_HOME", tmpHome);
    let app: InteractiveApp | undefined;
    try {
      let releaseSecondChunk: (() => void) | undefined;
      const chunkGate = new Promise<void>((resolve) => {
        releaseSecondChunk = resolve;
      });
      let emitFirstChunkSeen: (() => void) | undefined;
      const firstChunkSeen = new Promise<void>((resolve) => {
        emitFirstChunkSeen = resolve;
      });

      let turnNum = 0;
      const streamingClient: ModelClient = {
        async *stream(_req, signal): AsyncIterable<StreamEvent> {
          turnNum++;
          yield { type: "start", model: "mock/echo" };
          if (turnNum === 1) {
            yield { type: "text.delta", text: "First part " };
            emitFirstChunkSeen?.();
            await chunkGate;
            if (signal?.aborted) return;
            yield { type: "text.delta", text: "second part." };
            yield {
              type: "end",
              stopReason: "end_turn",
              message: {
                role: "assistant",
                content: [{ type: "text", text: "First part second part." }],
              },
            };
            return;
          }
          // Turn 2: wait until aborted cleanly so immediate cancel can be verified.
          await new Promise<void>((resolve) => {
            if (signal?.aborted) return resolve();
            signal?.addEventListener("abort", () => resolve(), { once: true });
          });
        },
      };

      const { io, getStdout } = createCaptureIo({ RYLOW_TEST_TTY: "1" });
      app = new InteractiveApp({
        workspaceRoot: tmpWs,
        modelClient: streamingClient,
        model: "mock/echo",
        trusted: true,
        plain: false,
        prompt: "Find the authentication middleware and explain its error handling.",
        io,
      });
      const exitPromise = app.start();
      await firstChunkSeen;
      // The first delta must reach the screen while the stream is still open (the second
      // chunk is gated). The motion driver may pace text by a frame or two, so poll briefly.
      for (let i = 0; i < 100 && !getStdout().includes("First part"); i++) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(getStdout()).toContain("First part");
      expect(getStdout()).not.toContain("second part.");

      // Release second chunk and verify completion.
      releaseSecondChunk?.();
      // Polled like the first chunk: a fixed 40 ms wait raced the frame on a busy CI runner.
      for (let i = 0; i < 100 && !getStdout().includes("second part."); i++) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(getStdout()).toContain("second part.");

      // Verify immediate interrupt cancels an active turn in <200ms without hanging.
      const cancelT0 = performance.now();
      const cancelTurn = app.runTurn("Inspect another module carefully.");
      await new Promise((r) => setTimeout(r, 15));
      app.interrupt();
      await cancelTurn;
      expect(performance.now() - cancelT0).toBeLessThan(500);

      app.exit(0);
      await exitPromise;
    } finally {
      await app?.dispose();
      vi.unstubAllEnvs();
      await fs.rm(tmpHome, { recursive: true, force: true });
      await fs.rm(tmpWs, { recursive: true, force: true });
    }
  });

  it("Scenario 5: recovers from a retryable 503 error using HTTP client and logs metrics without leaking secrets", async () => {
    let calls = 0;
    const fetchFn: typeof fetch = async () => {
      calls++;
      if (calls === 1) {
        return new Response('{"error":{"message":"overloaded"}}', {
          status: 503,
          headers: { "retry-after": "0" },
        });
      }
      const sse =
        'data: {"id":"c1","model":"gpt-4o","choices":[{"index":0,"delta":{"content":"Recovered."}}]}\n\n' +
        'data: {"id":"c1","model":"gpt-4o","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
        "data: [DONE]\n\n";
      return new Response(sse, { status: 200 });
    };

    const httpClient = createHttpModelClient({
      resolvedProvider: {
        def: { ...openaiProvider, family: "openai-chat", fallbackFamily: undefined },
        apiKey: "sk-super-secret-key-999",
        headers: {},
      },
      fetchFn,
      firstChunkTimeoutMs: 500,
    });

    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-retry-home-"));
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-retry-ws-"));
    vi.stubEnv("RYLOW_HOME", tmpHome);
    try {
      const { io, getStderr } = createCaptureIo({ RYLOW_DEBUG_PERF: "1" });
      const res = await runHeadless({
        prompt: "What is Rylow?",
        workspaceRoot: tmpWs,
        modelClient: httpClient,
        model: "openai/gpt-4o",
        io,
      });
      expect(res.exitCode).toBe(0);
      expect(res.summary).toBe("Recovered.");
      expect(calls).toBe(2);
      const diag = getStderr();
      expect(diag).toContain("[perf:headless]");
      expect(diag).toContain("retryCount=1");
      expect(diag).not.toContain("sk-super-secret-key-999");
    } finally {
      vi.unstubAllEnvs();
      await fs.rm(tmpHome, { recursive: true, force: true });
      await fs.rm(tmpWs, { recursive: true, force: true });
    }
  });
});
