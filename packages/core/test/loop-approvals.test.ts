import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ApprovalMode } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/loop/agent-runner.js";
import type { ToolApprovalPrompt } from "../src/loop/types.js";
import { ApprovalRuleManager } from "../src/policy/rules.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { registerFakeTool, ScriptedClient, toolPairErrors } from "./helpers/loop-harness.js";

describe("approvals fail closed and honor rules (P04-T04)", () => {
  let tempDir: string;
  let registry: ToolRegistry;
  let executed: string[];

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-approvals-"));
    registry = new ToolRegistry();
    executed = [];
    registerFakeTool(registry, "write_file", "R1", {
      onExecute: (a) => executed.push(`write_file:${String(a.path)}`),
    });
    registerFakeTool(registry, "shell", "R2", {
      onExecute: (a) => executed.push(`shell:${String(a.command)}`),
    });
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const newSession = () =>
    SessionStore.create({ projectRoot: tempDir, baseDir: tempDir, model: "mock/model" });

  const resultFor = (session: SessionStore, callId: string) =>
    session
      .getState()
      .messages.flatMap((m) => m.content)
      .find((b) => b.type === "tool_result" && b.toolCallId === callId);

  it("ask without an approval handler fails with NEEDS_APPROVAL and does not execute", async () => {
    const session = await newSession();
    const client = new ScriptedClient([
      { toolCalls: [{ id: "w1", name: "write_file", args: { path: "a.ts" } }] },
      { text: "ok" },
    ]);
    const outcome = await runAgent(
      { prompt: "edit", projectRoot: tempDir, session, model: "mock/model", mode: "ask" },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("done");
    expect(executed).toEqual([]);
    const result = resultFor(session, "w1");
    expect(result?.type === "tool_result" && result.content).toContain("NEEDS_APPROVAL");
    expect(toolPairErrors(session)).toEqual([]);
    await session.close();
  });

  it('"edit" decision never executes the original call', async () => {
    const session = await newSession();
    const client = new ScriptedClient([
      { toolCalls: [{ id: "w1", name: "write_file", args: { path: "a.ts" } }] },
      { text: "What should I change?" },
    ]);
    const outcome = await runAgent(
      {
        prompt: "edit",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        mode: "ask",
        onApprovalRequest: async () => ({ decision: "edit" }),
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("needs_input");
    expect(executed).toEqual([]);
    const result = resultFor(session, "w1");
    expect(result?.type === "tool_result" && result.content).toContain(
      "User chose to edit this action instead",
    );
    await session.close();
  });

  it("approve-for-session is honored for the next identical call without prompting", async () => {
    const session = await newSession();
    const rules = new ApprovalRuleManager();
    const npmTest = (id: string) => ({ id, name: "shell", args: { command: "npm test" } });
    const client = new ScriptedClient([
      { toolCalls: [npmTest("s1")] },
      { toolCalls: [npmTest("s2")] },
      { text: "tests ran twice" },
    ]);
    const prompts: ToolApprovalPrompt[] = [];
    const outcome = await runAgent(
      {
        prompt: "run tests",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        mode: "ask",
        getRules: () => rules.getSessionRules(),
        onApprovalRequest: async (p) => {
          prompts.push(p);
          await rules.resolveDecision({
            decision: "session",
            tool: p.name,
            args: p.args,
            risk: p.risk,
            workspaceRoot: tempDir,
          });
          return { decision: "approve_session" };
        },
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("done");
    expect(prompts).toHaveLength(1);
    expect(executed).toEqual(["shell:npm test", "shell:npm test"]);
    await session.close();
  });

  it("an untrusted workspace in auto mode asks like ask mode", async () => {
    const session = await newSession();
    const client = new ScriptedClient([
      { toolCalls: [{ id: "w1", name: "write_file", args: { path: "a.ts" } }] },
      { text: "done" },
    ]);
    let prompts = 0;
    await runAgent(
      {
        prompt: "edit",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        mode: "auto",
        isTrusted: false,
        onApprovalRequest: async () => {
          prompts += 1;
          return { decision: "approve_once" };
        },
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(prompts).toBe(1);
    expect(executed).toEqual(["write_file:a.ts"]);
    await session.close();
  });

  it("reads the mode per call, so a mid-run switch to plan applies to the next call", async () => {
    const session = await newSession();
    let mode: ApprovalMode = "auto-edit";
    const client = new ScriptedClient([
      { toolCalls: [{ id: "w1", name: "write_file", args: { path: "first.ts" } }] },
      { toolCalls: [{ id: "w2", name: "write_file", args: { path: "second.ts" } }] },
      { text: "done" },
    ]);
    await runAgent(
      {
        prompt: "edit",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        mode: "auto-edit",
        getMode: () => mode,
        onEvent: (e) => {
          if (e.type === "tool.completed") mode = "plan";
        },
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(executed).toEqual(["write_file:first.ts"]);
    const second = resultFor(session, "w2");
    expect(second?.type === "tool_result" && second.content).toContain("plan mode");
    await session.close();
  });
});
