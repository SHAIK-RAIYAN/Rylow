import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { type ContentBlock, defineToolContract, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent } from "../../src/loop/agent-runner.js";
import { SessionStore } from "../../src/session/store.js";
import { ToolRegistry } from "../../src/tools/registry.js";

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
    const turnData = this.turns[this.currentTurn] ?? {
      text: "I am definitely done, all tests pass!",
    };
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
      type: "usage",
      usage: { inputTokens: 100, outputTokens: 50 },
    };

    yield {
      type: "end",
      stopReason: turnData.toolCalls?.length ? "tool_use" : "end_turn",
      message: {
        role: "assistant",
        content,
      },
    };
  }
}

describe("Integration Scenario 3: Retry Budget Exhausted -> Blocked Report (M2-T08)", () => {
  let tempDir: string;
  let registry: ToolRegistry;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-verify-blocked-"));
    registry = new ToolRegistry();
  });

  afterEach(async () => {
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("halts with blocked_checks and never claims done when checks fail persistently (false-done = 0)", async () => {
    let checkRunCount = 0;

    registry.register({
      contract: defineToolContract({
        name: "edit_file",
        description: "Edit file in workspace",
        inputSchema: z.object({ path: z.string(), content: z.string() }),
        outputSchema: z.object({ updated: z.boolean() }),
        risk: "R1",
        concurrencySafe: false,
      }),
      execute: async () => ({ ok: true, data: { updated: true } }),
    });

    // Check always fails
    registry.register({
      contract: defineToolContract({
        name: "run_check",
        description: "Run verification checks",
        inputSchema: z.object({ kind: z.string() }),
        outputSchema: z.any(),
        risk: "R2",
        concurrencySafe: false,
      }),
      execute: async () => {
        checkRunCount += 1;
        return {
          ok: true,
          data: {
            status: "failed",
            summary: { failed: 2, passed: 3 },
            failures: [
              {
                file: "src/auth.test.ts",
                line: 30,
                message: "TypeError: cannot read property 'token' of undefined",
              },
            ],
          },
        };
      },
    });

    // Model attempts 4 turns:
    // Turn 1: edits file
    // Turn 2: claims done -> check fails (attempt 1/3) -> feedback turn
    // Turn 3: edits file -> claims done -> check fails (attempt 2/3) -> feedback turn
    // Turn 4: edits file -> claims done -> check fails (attempt 3/3) -> feedback turn
    // Turn 5: claims done again -> attempt 4 > 3 -> BLOCKED!
    const client = new ScriptedMockModelClient([
      {
        toolCalls: [
          { id: "e1", name: "edit_file", args: { path: "src/auth.ts", content: "attempt 1" } },
        ],
      },
      { text: "Done 1" },
      {
        toolCalls: [
          { id: "e2", name: "edit_file", args: { path: "src/auth.ts", content: "attempt 2" } },
        ],
      },
      { text: "Done 2" },
      {
        toolCalls: [
          { id: "e3", name: "edit_file", args: { path: "src/auth.ts", content: "attempt 3" } },
        ],
      },
      { text: "Done 3" },
      { text: "Done 4" },
    ]);

    const session = await SessionStore.create({
      projectRoot: tempDir,
      model: "mock/scripted",
      mode: "auto",
    });

    const collectedEvents: RylowEvent[] = [];

    const outcome = await runAgent(
      {
        prompt: "Fix the auth bug in src/auth.ts",
        projectRoot: tempDir,
        session,
        checks: {
          verifyOnFinish: true,
          maxFixAttempts: 3,
        },
        onEvent: (e) => collectedEvents.push(e),
        // run_check (R2) goes through policy since P04-T06; auto mode without a
        // sandbox asks, so the user approves the verification checks here.
        onApprovalRequest: async () => ({ decision: "approve_once" }),
      },
      {
        modelClient: client,
        toolRegistry: registry,
      },
    );

    // Assertions
    expect(outcome.status).toBe("blocked_checks");
    expect(outcome.exitCode).toBe(4);
    expect(checkRunCount).toBeGreaterThanOrEqual(3);

    // Verify false-done = 0: agent.completed with status: success was NEVER emitted
    const successfulDone = collectedEvents.find(
      (e) => e.type === "agent.completed" && e.data.status === "success",
    );
    expect(successfulDone).toBeUndefined();

    // Verification failure events
    const agentFailed = collectedEvents.find((e) => e.type === "agent.failed");
    expect(agentFailed).toBeDefined();
    expect(agentFailed?.data.error).toContain("Verification failed after 3 attempts");
  });
});
