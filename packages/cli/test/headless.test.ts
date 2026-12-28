import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { ToolRegistry, WorkspaceTrustStore } from "@rylow/core";
import { type ContentBlock, defineToolContract, rylowEventSchema } from "@rylow/protocol";
import { canonicalWorkspaceRoot } from "@rylow/sandbox";
import { describe, expect, it, vi } from "vitest";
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
          model: "mock/echo",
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
          model: "mock/echo",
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
          model: "mock/echo",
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
          model: "mock/echo",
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
          { toolCalls: [{ id: "p5", name: "ping", args: {} }] },
        ]);

        const result = await runHeadless({
          prompt: "Keep pinging",
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          model: "mock/echo",
          toolRegistry: registry,
          io,
        });

        expect(result.exitCode).toBe(4);
        expect(result.status).toBe("blocked");
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    // P04-T07: the turn limit hands back to the user (needs_input, exit 3)
    // instead of failing with budget_exceeded.
    it("Exit Code 3 (needs_input): reaching the turn limit", async () => {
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

        // Different args to avoid doom loop
        const mockClient = new ScriptedMockModelClient([
          { toolCalls: [{ id: "s1", name: "step_op", args: { i: 1 } }] },
          { toolCalls: [{ id: "s2", name: "step_op", args: { i: 2 } }] },
          { toolCalls: [{ id: "s3", name: "step_op", args: { i: 3 } }] },
        ]);

        const result = await runHeadless({
          prompt: "Run 3 steps",
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          model: "mock/echo",
          toolRegistry: registry,
          maxTurns: 2, // Limit to 2 turns
          io,
        });

        expect(result.exitCode).toBe(3);
        expect(result.status).toBe("needs_input");
        expect(result.summary).toBe('Reached the turn limit (2). Say "continue" to keep going.');
      } finally {
        await fs.rm(tmpDir, { recursive: true, force: true });
      }
    });

    it("an answer that ends with a question exits 3 but still prints on stdout (CLI-R02)", async () => {
      const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-headless-ask-"));
      try {
        const { io, getStdout, getStderr } = createMockIo();
        const result = await runHeadless({
          prompt: "set up the project",
          workspaceRoot: tmpDir,
          modelClient: new ScriptedMockModelClient([{ text: "Which package manager do you use?" }]),
          model: "mock/echo",
          io,
        });
        expect(result.exitCode).toBe(3);
        expect(getStdout()).toContain("Which package manager do you use?");
        expect(getStderr()).not.toContain("Which package manager do you use?");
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

        // P04-T03: one denial is fed back to the model; the run stops only
        // after three consecutive denials.
        const mockClient = new ScriptedMockModelClient(
          ["m_1", "m_2", "m_3"].map((id) => ({
            toolCalls: [{ id, name: "mutate_code", args: {} }],
          })),
        );

        const result = await runHeadless({
          prompt: "Mutate code",
          workspaceRoot: tmpDir,
          modelClient: mockClient,
          model: "mock/echo",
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

  it("P04-T06: without --yes, verification checks are skipped and the run still succeeds", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-headless-verify-"));
    try {
      await new WorkspaceTrustStore().trust(canonicalWorkspaceRoot(tmpDir));
      const { io } = createMockIo();
      const registry = new ToolRegistry();
      let checks = 0;
      registry.register({
        contract: defineToolContract({
          name: "write_file",
          description: "Write",
          inputSchema: z.object({ path: z.string() }),
          outputSchema: z.any(),
          risk: "R1",
          concurrencySafe: false,
        }),
        execute: async (input) => ({ ok: true, data: { path: input.path } }),
      });
      registry.register({
        contract: defineToolContract({
          name: "run_check",
          description: "Check",
          inputSchema: z.object({ kind: z.string() }),
          outputSchema: z.any(),
          risk: "R2",
          concurrencySafe: false,
        }),
        execute: async () => {
          checks += 1;
          return { ok: true, data: { status: "passed" } };
        },
      });
      const result = await runHeadless({
        prompt: "edit",
        workspaceRoot: tmpDir,
        modelClient: new ScriptedMockModelClient([
          { toolCalls: [{ id: "w1", name: "write_file", args: { path: "a.ts" } }] },
          { text: "Edited a.ts." },
        ]),
        model: "mock/echo",
        toolRegistry: registry,
        mode: "auto",
        io,
      });
      expect(result.exitCode).toBe(0);
      expect(checks).toBe(0);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("P04-T06 regression: skips verification without --yes even when R2 tools are auto-allowed (e.g. active sandbox or rule), and runs verification with --yes", async () => {
    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-headless-home-"));
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-headless-verify-reg-"));
    vi.stubEnv("RYLOW_HOME", tmpHome);
    try {
      await new WorkspaceTrustStore({
        trustFilePath: path.join(tmpHome, "trust.json"),
      }).trust(canonicalWorkspaceRoot(tmpDir));
      const { io } = createMockIo();
      const makeRegistry = (onCheck: () => void) => {
        const reg = new ToolRegistry();
        reg.register({
          contract: defineToolContract({
            name: "write_file",
            description: "Write",
            inputSchema: z.object({ path: z.string() }),
            outputSchema: z.any(),
            risk: "R1",
            concurrencySafe: false,
          }),
          execute: async (input) => ({ ok: true, data: { path: input.path } }),
        });
        reg.register({
          contract: defineToolContract({
            name: "run_check",
            description: "Check",
            inputSchema: z.object({ kind: z.string() }),
            outputSchema: z.any(),
            risk: "R2",
            concurrencySafe: false,
          }),
          execute: async () => {
            onCheck();
            return { ok: true, data: { status: "passed" } };
          },
        });
        return reg;
      };

      // Configure verifyAfterEdit and allowYolo in user settings so R2 run_check does not prompt on any OS.
      await fs.writeFile(
        path.join(tmpHome, "settings.json"),
        JSON.stringify({
          permissions: { allowYolo: true },
          checks: { verifyAfterEdit: true, verifyKinds: ["typecheck"] },
        }),
        "utf8",
      );

      let checksWithoutYes = 0;
      const noYesResult = await runHeadless({
        prompt: "edit",
        workspaceRoot: tmpDir,
        modelClient: new ScriptedMockModelClient([
          { toolCalls: [{ id: "w1", name: "write_file", args: { path: "a.ts" } }] },
          { text: "Edited a.ts." },
        ]),
        model: "mock/echo",
        toolRegistry: makeRegistry(() => {
          checksWithoutYes += 1;
        }),
        mode: "yolo",
        io,
      });
      expect(noYesResult.exitCode).toBe(0);
      expect(checksWithoutYes).toBe(0);

      let checksWithYes = 0;
      const yesResult = await runHeadless({
        prompt: "edit",
        workspaceRoot: tmpDir,
        modelClient: new ScriptedMockModelClient([
          { toolCalls: [{ id: "w2", name: "write_file", args: { path: "b.ts" } }] },
          { text: "Edited b.ts." },
        ]),
        model: "mock/echo",
        toolRegistry: makeRegistry(() => {
          checksWithYes += 1;
        }),
        mode: "auto",
        yes: true,
        io,
      });
      expect(yesResult.exitCode).toBe(0);
      expect(checksWithYes).toBe(1);
    } finally {
      vi.unstubAllEnvs();
      await fs.rm(tmpHome, { recursive: true, force: true });
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  describe("CLI router integration", () => {
    it("routes 'rylow run' command with arguments through runCli", async () => {
      const { io, getStderr } = createMockIo();
      const code = await runCli(["run"], io);
      expect(code).toBe(2);
      expect(getStderr()).toContain("Error: missing required prompt");
    });

    it("routes 'rylow -p' flag alias through runCli", async () => {
      // No model is configured in the isolated test home, so the headless runner
      // is reached and stops with setup guidance (exit 2) instead of pretending
      // to answer.
      const { io, getStderr } = createMockIo();
      const code = await runCli(["-p", "hello world"], io);
      expect(code).toBe(2);
      expect(getStderr()).toContain("No model configured");
    });
  });
});
