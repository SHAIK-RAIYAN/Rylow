import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/loop/agent-runner.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { registerFakeTool, ScriptedClient, toolPairErrors } from "./helpers/loop-harness.js";

describe("policy denials keep the run alive (P04-T03)", () => {
  let tempDir: string;
  let registry: ToolRegistry;
  let writes: number;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-deny-"));
    registry = new ToolRegistry();
    writes = 0;
    registerFakeTool(registry, "write_file", "R1", { onExecute: () => writes++ });
    registerFakeTool(registry, "read_file", "R0");
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const newSession = () =>
    SessionStore.create({ projectRoot: tempDir, baseDir: tempDir, model: "mock/model" });

  it("plan mode: a denied write becomes a tool result and the model adapts", async () => {
    const session = await newSession();
    const client = new ScriptedClient([
      {
        toolCalls: [
          { id: "w1", name: "write_file", args: { path: "a.ts", content: "x" } },
          { id: "r1", name: "read_file", args: { path: "b.ts" } },
        ],
      },
      { text: "Here is the plan instead." },
    ]);

    const outcome = await runAgent(
      { prompt: "edit a.ts", projectRoot: tempDir, session, model: "mock/model", mode: "plan" },
      { modelClient: client, toolRegistry: registry },
    );

    expect(outcome.status).toBe("done");
    expect(outcome.finalAnswer).toBe("Here is the plan instead.");
    expect(writes).toBe(0);
    const denied = session
      .getState()
      .messages.flatMap((m) => m.content)
      .find((b) => b.type === "tool_result" && b.toolCallId === "w1");
    expect(denied?.type === "tool_result" && denied.content).toContain(
      'POLICY_DENIED: "write_file" is not allowed in plan mode. You are in plan mode',
    );
    // The read after the denied write still ran.
    const read = session
      .getState()
      .messages.flatMap((m) => m.content)
      .find((b) => b.type === "tool_result" && b.toolCallId === "r1");
    expect(read?.type === "tool_result" && read.ok).toBe(true);
    expect(toolPairErrors(session)).toEqual([]);
    await session.close();
  });

  it("stops with policy_denied after 3 consecutive denials, every call answered", async () => {
    const session = await newSession();
    const write = (id: string) => ({ id, name: "write_file", args: { path: `${id}.ts` } });
    const client = new ScriptedClient([
      { toolCalls: [write("a")] },
      { toolCalls: [write("b")] },
      { toolCalls: [write("c"), write("d"), { id: "r", name: "read_file", args: {} }] },
    ]);

    const outcome = await runAgent(
      { prompt: "edit", projectRoot: tempDir, session, model: "mock/model", mode: "plan" },
      { modelClient: client, toolRegistry: registry },
    );

    expect(outcome.status).toBe("policy_denied");
    expect(outcome.exitCode).toBe(6);
    expect(outcome.finalAnswer).toContain("3 consecutive policy denials");
    expect(writes).toBe(0);
    expect(toolPairErrors(session)).toEqual([]);
    await session.close();
  });

  it("a successful tool call resets the denial count", async () => {
    const session = await newSession();
    const write = (id: string) => ({ id, name: "write_file", args: { path: `${id}.ts` } });
    const read = (id: string) => ({ id, name: "read_file", args: {} });
    const client = new ScriptedClient([
      { toolCalls: [write("a")] },
      { toolCalls: [write("b")] },
      { toolCalls: [read("r1")] },
      { toolCalls: [write("c")] },
      { text: "ok" },
    ]);

    const outcome = await runAgent(
      { prompt: "edit", projectRoot: tempDir, session, model: "mock/model", mode: "plan" },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("done");
    await session.close();
  });

  it("an error mid-tool-phase still answers every proposed call", async () => {
    const session = await newSession();
    const client = new ScriptedClient([
      {
        toolCalls: [
          { id: "w1", name: "write_file", args: {} },
          { id: "w2", name: "write_file", args: {} },
        ],
      },
    ]);

    await expect(
      runAgent(
        {
          prompt: "edit",
          projectRoot: tempDir,
          session,
          model: "mock/model",
          mode: "ask",
          onApprovalRequest: async () => {
            throw new Error("approval UI crashed");
          },
        },
        { modelClient: client, toolRegistry: registry },
      ),
    ).rejects.toThrow("approval UI crashed");

    expect(toolPairErrors(session)).toEqual([]);
    const failed = session.getEvents().filter((e) => e.type === "tool.failed");
    expect(failed.map((e) => e.type === "tool.failed" && e.data.code)).toEqual([
      "TOOL_INTERRUPTED",
      "TOOL_INTERRUPTED",
    ]);
    await session.close();
  });
});
