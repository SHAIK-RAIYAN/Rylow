import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { ToolRegistry } from "@rylow/core";
import { type ContentBlock, defineToolContract, rylowEventSchema } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runCli } from "../src/cli.js";
import { runHeadless } from "../src/headless/runner.js";

class ScriptedMockModelClient implements ModelClient {
  private readonly turns: Array<{
    text?: string;
    deltas?: string[];
    toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
  }>;
  private currentTurn = 0;

  constructor(
    turns: Array<{
      text?: string;
      deltas?: string[];
      toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
      costUsd?: number;
    }>,
  ) {
    this.turns = turns;
  }

  async *stream(_req: NormalizedRequest, _signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const turnData = this.turns[this.currentTurn] ?? {
      text: "Default mock response",
    };
    this.currentTurn += 1;

    yield { type: "start", model: "mock-model" };

    if (turnData.deltas) {
      for (const d of turnData.deltas) {
        yield { type: "text.delta", text: d };
      }
    } else if (turnData.text) {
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

    if (turnData.costUsd !== undefined) {
      yield {
        type: "usage",
        usage: {
          inputTokens: 100,
          outputTokens: 50,
          costUsd: turnData.costUsd,
        },
      };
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
  let stderrData = "";
  const stdinEmitter = new EventEmitter();

  const io = {
    stdin: stdinEmitter as unknown as NodeJS.ReadableStream,
    stdout: {
      write: (data: string) => {
        stdoutData += data;
        return true;
      },
      columns: 80,
      rows: 24,
    },
    stderr: {
      write: (data: string) => {
        stderrData += data;
        return true;
      },
    },
    env: {
      RYLOW_TEST_TTY: "0",
      NO_COLOR: "1",
    },
  };

  return {
    io,
    getStdout: () => stdoutData,
    getStderr: () => stderrData,
    clear: () => {
      stdoutData = "";
      stderrData = "";
    },
  };
}

describe("Headless Runner & NDJSON Streaming (M1-T20 / Integration Scenario 13)", () => {
  describe("Exit codes 0–6 & 130", () => {
    it("Exit Code 0 (done): runs in plain mode and writes final answer to stdout", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-headless-0-"));
      try {
        const { io, getStdout } = createMockIo();
        const mockClient = new ScriptedMockModelClient([
          { text: "All unit tests passed successfully." },
        ]);

        const result = await runHeadless({
          prompt: "Run tests",
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          io,
        });

        expect(result.exitCode).toBe(0);
        expect(result.status).toBe("success");
        expect(result.summary).toBe("All unit tests passed successfully.");
        expect(getStdout()).toBe("All unit tests passed successfully.\n");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("Exit Code 0 (done): runs in --json mode, emits NDJSON events, and validates final run.result", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-headless-json-"));
      try {
        const { io, getStdout } = createMockIo();
        const mockClient = new ScriptedMockModelClient([{ text: "Build artifact generated." }]);

        const result = await runHeadless({
          prompt: "Compile app",
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          json: true,
          io,
        });

        expect(result.exitCode).toBe(0);
        expect(result.status).toBe("success");

        const lines = getStdout().trim().split("\n");
        expect(lines.length).toBeGreaterThanOrEqual(3);

        // Validate every NDJSON line against @rylow/protocol schema
        for (const line of lines) {
          const parsed = JSON.parse(line);
          const validated = rylowEventSchema.safeParse(parsed);
          expect(validated.success).toBe(true);
        }

        // Final line must be run.result
        const lastLine = JSON.parse(lines[lines.length - 1] ?? "{}");
        expect(lastLine.type).toBe("run.result");
        expect(lastLine.data.exitCode).toBe(0);
        expect(lastLine.data.status).toBe("success");
        expect(lastLine.data.summary).toBe("Build artifact generated.");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("Exit Code 2 (usage): returns error 2 and prints usage when prompt is missing", async () => {
      const { io, getStderr } = createMockIo();

      const result = await runHeadless({
        prompt: "",
        io,
      });

      expect(result.exitCode).toBe(2);
      expect(result.status).toBe("error");
      expect(getStderr()).toContain("Error: missing required prompt");
    });

    it("Exit Code 3 (needs_input): stops when approval needed in headless mode without --yes", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-headless-3-"));
      try {
        const { io, getStdout } = createMockIo();

        const riskyContract = defineToolContract({
          name: "restart_service",
          description: "Restarts system service",
          inputSchema: z.object({ service: z.string() }),
          outputSchema: z.object({ ok: z.boolean() }),
          risk: "R2",
          concurrencySafe: false,
        });

        const registry = new ToolRegistry();
        let executed = false;
        registry.register({
          contract: riskyContract,
          execute: async () => {
            executed = true;
            return { ok: true, output: { ok: true } };
          },
        });

        const mockClient = new ScriptedMockModelClient([
          {
            toolCalls: [
              {
                id: "c_1",
                name: "restart_service",
                args: { service: "api" },
              },
            ],
          },
        ]);

        const result = await runHeadless({
          prompt: "Restart api service",
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          toolRegistry: registry,
          mode: "ask",
          yes: false, // No auto-approval
          json: true,
          io,
        });

        expect(result.exitCode).toBe(3);
        expect(result.status).toBe("needs_input");
        expect(executed).toBe(false);

        // Verify final line run.result has exitCode 3
        const lines = getStdout().trim().split("\n");
        const lastLine = JSON.parse(lines[lines.length - 1] ?? "{}");
        expect(lastLine.type).toBe("run.result");
        expect(lastLine.data.exitCode).toBe(3);
        expect(lastLine.data.status).toBe("needs_input");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("Auto-approves with --yes: executes R2 tool and finishes with exit code 0", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-headless-yes-"));
      try {
        const { io } = createMockIo();

        const riskyContract = defineToolContract({
          name: "restart_service",
          description: "Restarts system service",
          inputSchema: z.object({ service: z.string() }),
          outputSchema: z.object({ ok: z.boolean() }),
          risk: "R2",
          concurrencySafe: false,
        });

        const registry = new ToolRegistry();
        let executed = false;
        registry.register({
          contract: riskyContract,
          execute: async () => {
            executed = true;
            return { ok: true, output: { ok: true } };
          },
        });

        const mockClient = new ScriptedMockModelClient([
          {
            toolCalls: [
              {
                id: "c_2",
                name: "restart_service",
                args: { service: "worker" },
              },
            ],
          },
          {
            text: "Service restarted successfully.",
          },
        ]);

        const result = await runHeadless({
          prompt: "Restart worker",
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          toolRegistry: registry,
          mode: "ask",
          yes: true, // Auto-approve allowed non-dangerous
          io,
        });

        expect(result.exitCode).toBe(0);
        expect(result.status).toBe("success");
        expect(executed).toBe(true);
        expect(result.summary).toBe("Service restarted successfully.");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("Exit Code 4 (blocked_loop): triggers doom loop guard on repetitive identical tool calls", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-headless-4-"));
      try {
        const { io } = createMockIo();

        const pingContract = defineToolContract({
          name: "ping",
          description: "Ping",
          inputSchema: z.object({}),
          outputSchema: z.object({ ok: z.boolean() }),
          risk: "R0",
          concurrencySafe: true,
        });

        const registry = new ToolRegistry();
        registry.register({
          contract: pingContract,
          execute: async () => ({ ok: true, output: { ok: true } }),
        });

        // 4 identical ping calls in sequence
        const mockClient = new ScriptedMockModelClient([
          { toolCalls: [{ id: "p1", name: "ping", args: {} }] },
          { toolCalls: [{ id: "p2", name: "ping", args: {} }] },
          { toolCalls: [{ id: "p3", name: "ping", args: {} }] },
          { toolCalls: [{ id: "p4", name: "ping", args: {} }] },
        ]);

        const result = await runHeadless({
          prompt: "Keep pinging",
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          toolRegistry: registry,
          io,
        });

        expect(result.exitCode).toBe(4);
        expect(result.status).toBe("blocked");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("Exit Code 5 (budget_exceeded): exceeds cost budget", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-headless-5-"));
      try {
        const { io } = createMockIo();

        const pingContract = defineToolContract({
          name: "step_op",
          description: "Step",
          inputSchema: z.object({ i: z.number() }),
          outputSchema: z.object({}),
          risk: "R0",
          concurrencySafe: true,
        });

        const registry = new ToolRegistry();
        registry.register({
          contract: pingContract,
          execute: async () => ({ ok: true, output: {} }),
        });

        const mockClient = new ScriptedMockModelClient([
          {
            costUsd: 0.25,
            toolCalls: [{ id: "s1", name: "step_op", args: { i: 1 } }],
          },
        ]);

        const result = await runHeadless({
          prompt: "Run step",
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          toolRegistry: registry,
          maxCostUsd: 0.1, // Cap is lower than 0.25
          io,
        });

        expect(result.exitCode).toBe(5);
        expect(result.status).toBe("budget_exceeded");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("Turn budget reached: returns needs_input with exit code 0", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-headless-turns-"));
      try {
        const { io } = createMockIo();

        const pingContract = defineToolContract({
          name: "step_op",
          description: "Step",
          inputSchema: z.object({ i: z.number() }),
          outputSchema: z.object({}),
          risk: "R0",
          concurrencySafe: true,
        });

        const registry = new ToolRegistry();
        registry.register({
          contract: pingContract,
          execute: async () => ({ ok: true, output: {} }),
        });

        const mockClient = new ScriptedMockModelClient([
          { toolCalls: [{ id: "s1", name: "step_op", args: { i: 1 } }] },
          { toolCalls: [{ id: "s2", name: "step_op", args: { i: 2 } }] },
          { toolCalls: [{ id: "s3", name: "step_op", args: { i: 3 } }] },
        ]);

        const result = await runHeadless({
          prompt: "Run 3 steps",
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          toolRegistry: registry,
          maxTurns: 2,
          io,
        });

        expect(result.exitCode).toBe(0);
        expect(result.status).toBe("needs_input");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("Exit Code 6 (policy_denied): blocks mutating tool execution in plan mode", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-headless-6-"));
      try {
        const { io } = createMockIo();

        const mutateContract = defineToolContract({
          name: "mutate_code",
          description: "Mutate code",
          inputSchema: z.object({}),
          outputSchema: z.object({}),
          risk: "R1",
          concurrencySafe: false,
        });

        const registry = new ToolRegistry();
        registry.register({
          contract: mutateContract,
          execute: async () => ({ ok: true, output: {} }),
        });

        const mockClient = new ScriptedMockModelClient([
          {
            toolCalls: [{ id: "m_1", name: "mutate_code", args: {} }],
          },
          {
            toolCalls: [{ id: "m_2", name: "mutate_code", args: {} }],
          },
          {
            toolCalls: [{ id: "m_3", name: "mutate_code", args: {} }],
          },
        ]);

        const result = await runHeadless({
          prompt: "Mutate code",
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          toolRegistry: registry,
          mode: "plan", // plan mode strictly forbids mutating tools
          yes: true,
          io,
        });

        expect(result.exitCode).toBe(6);
        expect(result.status).toBe("blocked");
        expect(result.summary).toContain("POLICY_DENIED");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe("CLI router integration", () => {
    it("routes 'rylow run' command with arguments through runCli", async () => {
      const { io, getStderr } = createMockIo();
      const code = await runCli(["run"], io);
      expect(code).toBe(2);
      expect(getStderr()).toContain("Error: missing required prompt");
    });

    it("routes 'rylow -p' flag alias through runCli and reports missing auth cleanly", async () => {
      const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-cli-p-home-"));
      try {
        const { io, getStderr } = createMockIo({ RYLOW_HOME: tmpHome, PATH: process.env.PATH });
        const code = await runCli(["-p", "hello world", "--model", "openai/gpt-4o"], io);
        expect(code).not.toBe(0);
        expect(getStderr()).toContain("PROVIDER_AUTH_MISSING");
      } finally {
        await fs.rm(tmpHome, { recursive: true, force: true });
      }
    });

    it("emits PROVIDER_AUTH_MISSING in NDJSON error.raised when running headless without an API key", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-headless-auth-missing-"));
      const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-headless-auth-home-"));
      try {
        const { io, getStdout } = createMockIo({ RYLOW_HOME: tmpHome, PATH: process.env.PATH });
        const result = await runHeadless({
          prompt: "hello",
          workspaceRoot: tmpDir,
          model: "openai/gpt-4o",
          json: true,
          io,
        });

        expect(result.exitCode).toBe(1);
        expect(result.status).toBe("error");
        expect(getStdout()).toContain("PROVIDER_AUTH_MISSING");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
        await fs.rm(tmpHome, { recursive: true, force: true });
      }
    });
  });
});
