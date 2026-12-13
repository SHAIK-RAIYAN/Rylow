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

/**
 * Scripted Mock Client for deterministic multi-turn replay.
 */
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
      text: "Default final answer",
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

describe("Integration Scenario 2: Verify-After-Edit & Self-Correction (M2-T08)", () => {
  let tempDir: string;
  let registry: ToolRegistry;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-verify-retry-"));
    registry = new ToolRegistry();
  });

  afterEach(async () => {
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("triggers verification after edits, injects feedback on check failure, and completes when fix passes", async () => {
    // 1. Setup mock edit_file and run_check tools
    let testAttempts = 0;

    registry.register({
      contract: defineToolContract({
        name: "edit_file",
        description: "Edit file in workspace",
        inputSchema: z.object({ path: z.string(), content: z.string() }),
        outputSchema: z.object({ updated: z.boolean() }),
        risk: "R1",
        concurrencySafe: false,
      }),
      execute: async (_input) => {
        return { ok: true, data: { updated: true } };
      },
    });

    registry.register({
      contract: defineToolContract({
        name: "run_check",
        description: "Run verification checks",
        inputSchema: z.object({ kind: z.string() }),
        outputSchema: z.any(),
        risk: "R2",
        concurrencySafe: false,
      }),
      execute: async (input) => {
        if (input.kind !== "test") {
          return { ok: true, data: { status: "not_configured" } };
        }
        testAttempts += 1;
        // Attempt 1 fails, Attempt 2 succeeds
        if (testAttempts === 1) {
          return {
            ok: true,
            data: {
              status: "failed",
              summary: { failed: 1, passed: 9 },
              failures: [
                {
                  file: "src/math.test.ts",
                  line: 15,
                  message: "AssertionError: expected 5 to equal 6",
                },
              ],
            },
          };
        }
        return {
          ok: true,
          data: {
            status: "passed",
            summary: { failed: 0, passed: 10 },
            failures: [],
          },
        };
      },
    });

    // 2. Scripted model:
    // Turn 1: edits file
    // Turn 2: claims done ("Fixed math.ts") -> triggers verification -> check fails -> feedback injected
    // Turn 3: edits file again with correct fix
    // Turn 4: claims done ("Fixed math.ts properly now") -> verification passes -> done!
    const client = new ScriptedMockModelClient([
      {
        toolCalls: [
          {
            id: "call_edit_1",
            name: "edit_file",
            args: { path: "src/math.ts", content: "export const add = (a, b) => a - b;" },
          },
        ],
      },
      {
        text: "I have edited math.ts and the task is done.",
      },
      {
        toolCalls: [
          {
            id: "call_edit_2",
            name: "edit_file",
            args: { path: "src/math.ts", content: "export const add = (a, b) => a + b;" },
          },
        ],
      },
      {
        text: "I have resolved the AssertionError. All tests now pass.",
      },
    ]);

    const session = await SessionStore.create({
      projectRoot: tempDir,
      model: "mock/scripted",
      mode: "auto",
    });

    const collectedEvents: RylowEvent[] = [];

    const outcome = await runAgent(
      {
        prompt: "Fix the add function in src/math.ts",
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

    // 3. Assertions
    expect(outcome.status).toBe("done");
    expect(outcome.exitCode).toBe(0);
    expect(testAttempts).toBe(2);

    // Check events sequence
    const userFeedbackEvents = collectedEvents.filter(
      (e) => e.type === "user.message" && e.data.text.includes("Verification failed (attempt 1/3)"),
    );
    expect(userFeedbackEvents).toHaveLength(1);
    expect(userFeedbackEvents[0]?.data.text).toContain("src/math.test.ts:15");
    expect(userFeedbackEvents[0]?.data.text).toContain("Fix the root cause");

    // Agent completed successfully
    const agentCompleted = collectedEvents.find((e) => e.type === "agent.completed");
    expect(agentCompleted).toBeDefined();
    expect(agentCompleted?.data.status).toBe("success");
  });
});
