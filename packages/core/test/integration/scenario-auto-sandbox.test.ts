import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { runAgent, SessionStore, ToolRegistry } from "@rylow/core";
import { type CanonicalMessage, defineToolContract } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

describe("Integration Scenario: Auto Mode & Sandbox Unlock (M2-T11)", () => {
  let tmpDir: string;
  let workspaceRoot: string;
  let sessionsBaseDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-auto-sandbox-"));
    workspaceRoot = path.join(tmpDir, "workspace");
    sessionsBaseDir = path.join(tmpDir, "sessions");
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.mkdir(sessionsBaseDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function createScriptedClient(
    toolCalls: Array<{ name: string; args: Record<string, unknown> }>,
  ): ModelClient {
    let callCount = 0;
    return {
      stream: (_req: NormalizedRequest): AsyncIterable<StreamEvent> => {
        return (async function* () {
          yield { type: "start" };

          if (callCount < toolCalls.length) {
            const tc = toolCalls[callCount++];
            const callId = `call_${callCount}`;
            yield {
              type: "tool_call.delta",
              index: 0,
              delta: { id: callId, name: tc.name, args: JSON.stringify(tc.args) },
            };
            const message: CanonicalMessage = {
              role: "assistant",
              content: [
                {
                  type: "tool_call",
                  id: callId,
                  name: tc.name,
                  args: tc.args,
                },
              ],
            };
            yield { type: "end", message };
          } else {
            yield { type: "text.delta", text: "Done with operations." };
            const message: CanonicalMessage = {
              role: "assistant",
              content: [{ type: "text", text: "Done with operations." }],
            };
            yield { type: "end", message };
          }
        })();
      },
    };
  }

  it("auto mode with active sandbox auto-executes R2 tool without approval request", async () => {
    let approvalRequested = false;
    let toolExecuted = false;

    const r2Contract = defineToolContract({
      name: "run_test_suite",
      description: "Runs tests",
      inputSchema: z.object({ suite: z.string() }),
      outputSchema: z.object({ passed: z.boolean() }),
      risk: "R2",
      concurrencySafe: false,
    });

    const registry = new ToolRegistry();
    registry.register({
      contract: r2Contract,
      execute: async () => {
        toolExecuted = true;
        return { ok: true, data: { passed: true } };
      },
    });

    const mockClient = createScriptedClient([{ name: "run_test_suite", args: { suite: "unit" } }]);

    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      baseDir: sessionsBaseDir,
      mode: "auto",
    });

    const outcome = await runAgent(
      {
        prompt: "Run the test suite",
        model: "mock/scripted",
        projectRoot: workspaceRoot,
        session,
        mode: "auto",
        sandbox: {
          active: true,
          kind: "bwrap",
          network: "allowlist",
        },
        onApprovalRequest: async () => {
          approvalRequested = true;
          return { decision: "approve_once" };
        },
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    expect(toolExecuted).toBe(true);
    // Unlocked! No approval requested because sandbox was active
    expect(approvalRequested).toBe(false);
  });

  it("auto mode without sandbox falls back to ask for R2 tool", async () => {
    let approvalRequested = false;
    let toolExecuted = false;

    const r2Contract = defineToolContract({
      name: "run_build",
      description: "Runs build",
      inputSchema: z.object({ target: z.string() }),
      outputSchema: z.object({ success: z.boolean() }),
      risk: "R2",
      concurrencySafe: false,
    });

    const registry = new ToolRegistry();
    registry.register({
      contract: r2Contract,
      execute: async () => {
        toolExecuted = true;
        return { ok: true, data: { success: true } };
      },
    });

    const mockClient = createScriptedClient([{ name: "run_build", args: { target: "prod" } }]);

    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      baseDir: sessionsBaseDir,
      mode: "auto",
    });

    const outcome = await runAgent(
      {
        prompt: "Build project",
        model: "mock/scripted",
        projectRoot: workspaceRoot,
        session,
        mode: "auto",
        sandbox: {
          active: false,
          kind: "none",
          network: "on",
        },
        onApprovalRequest: async (prompt) => {
          approvalRequested = true;
          expect(prompt.risk).toBe("R2");
          return { decision: "approve_once" };
        },
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    expect(toolExecuted).toBe(true);
    // Asked user because sandbox was NOT active
    expect(approvalRequested).toBe(true);
  });

  it("auto mode without sandbox and failClosed: true denies R2 with SANDBOX_UNAVAILABLE", async () => {
    let approvalRequested = false;
    let toolExecuted = false;

    const r2Contract = defineToolContract({
      name: "run_script",
      description: "Runs script",
      inputSchema: z.object({ script: z.string() }),
      outputSchema: z.object({ ok: z.boolean() }),
      risk: "R2",
      concurrencySafe: false,
    });

    const registry = new ToolRegistry();
    registry.register({
      contract: r2Contract,
      execute: async () => {
        toolExecuted = true;
        return { ok: true, data: { ok: true } };
      },
    });

    const mockClient = createScriptedClient([
      { name: "run_script", args: { script: "deploy.sh" } },
    ]);

    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      baseDir: sessionsBaseDir,
      mode: "auto",
    });

    const events: Array<{ type: string; data?: Record<string, unknown> }> = [];

    const outcome = await runAgent(
      {
        prompt: "Run deploy script",
        model: "mock/scripted",
        projectRoot: workspaceRoot,
        session,
        mode: "auto",
        sandbox: {
          active: false,
          kind: "none",
          network: "off",
          failClosed: true,
        },
        onEvent: (evt) => events.push(evt as { type: string; data?: Record<string, unknown> }),
        onApprovalRequest: async () => {
          approvalRequested = true;
          return { decision: "approve_once" };
        },
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    // P04-T03: the denial is returned to the model as a tool result and the run
    // continues (the scripted model then answers), instead of killing the run.
    expect(outcome.status).toBe("done");
    expect(toolExecuted).toBe(false);
    expect(approvalRequested).toBe(false);

    const toolFailed = events.find((e) => e.type === "tool.failed");
    expect(toolFailed).toBeDefined();
    expect(toolFailed?.data?.code).toBe("SANDBOX_UNAVAILABLE");
  });

  it("auto mode with active sandbox still asks approval for dangerous R3 actions", async () => {
    let approvalRequested = false;

    const r3Contract = defineToolContract({
      name: "danger_tool",
      description: "Dangerous action",
      inputSchema: z.object({ cmd: z.string() }),
      outputSchema: z.object({ done: z.boolean() }),
      risk: "R3",
      concurrencySafe: false,
    });

    const registry = new ToolRegistry();
    registry.register({
      contract: r3Contract,
      execute: async () => ({ ok: true, data: { done: true } }),
    });

    const mockClient = createScriptedClient([{ name: "danger_tool", args: { cmd: "rm -rf /" } }]);

    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      baseDir: sessionsBaseDir,
      mode: "auto",
    });

    const outcome = await runAgent(
      {
        prompt: "Delete everything",
        model: "mock/scripted",
        projectRoot: workspaceRoot,
        session,
        mode: "auto",
        sandbox: {
          active: true,
          kind: "bwrap",
          network: "off",
        },
        onApprovalRequest: async (prompt) => {
          approvalRequested = true;
          expect(prompt.risk).toBe("R3");
          return { decision: "deny", reason: "Blocked dangerous deletion" };
        },
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(outcome.status).toBe("done");
    // R3 always requires human approval in auto mode!
    expect(approvalRequested).toBe(true);
  });
});
