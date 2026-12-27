import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/loop/agent-runner.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { registerFakeTool, ScriptedClient, toolPairErrors } from "./helpers/loop-harness.js";

describe("abort cleanup (P04-T09)", () => {
  let tempDir: string;
  let registry: ToolRegistry;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-abort-"));
    registry = new ToolRegistry();
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const newSession = () =>
    SessionStore.create({ projectRoot: tempDir, baseDir: tempDir, model: "mock/model" });

  it("aborting mid-stream completes the turn as cancelled", async () => {
    const session = await newSession();
    const controller = new AbortController();
    const client = new ScriptedClient([{ text: "partial", delayMs: 200 }]);
    setTimeout(() => controller.abort(), 20);

    const outcome = await runAgent(
      {
        prompt: "go",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        signal: controller.signal,
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("cancelled");
    const last = outcome.events.at(-1);
    expect(last?.type === "turn.completed" && last.data.status).toBe("cancelled");
    expect(session.getEvents().some((e) => e.type === "assistant.message")).toBe(false);
    await session.close();
  });

  it("aborting mid-tool answers every call and keeps the history valid", async () => {
    const session = await newSession();
    const controller = new AbortController();
    registerFakeTool(registry, "shell", "R1", {
      onExecute: () => controller.abort(),
      delayMs: () => 10,
    });
    registerFakeTool(registry, "write_file", "R1");
    const client = new ScriptedClient([
      {
        toolCalls: [
          { id: "s1", name: "shell", args: { command: "sleep" } },
          { id: "w1", name: "write_file", args: { path: "a.ts" } },
        ],
      },
    ]);

    const outcome = await runAgent(
      {
        prompt: "go",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        mode: "auto-edit",
        signal: controller.signal,
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("cancelled");
    expect(toolPairErrors(session)).toEqual([]);
    // The call that was running and the one that never started are both recorded as cancelled.
    const cancelled = session
      .getEvents()
      .flatMap((e) => (e.type === "tool.cancelled" ? [e.data.callId] : []));
    expect(cancelled).toEqual(["s1", "w1"]);
    const last = outcome.events.at(-1);
    expect(last?.type === "turn.completed" && last.data.status).toBe("cancelled");
    await session.close();
  });

  it("aborting while an approval prompt is open cancels instead of hanging", async () => {
    const session = await newSession();
    const controller = new AbortController();
    registerFakeTool(registry, "write_file", "R1");
    const client = new ScriptedClient([
      { toolCalls: [{ id: "w1", name: "write_file", args: { path: "a.ts" } }] },
    ]);

    const outcome = await runAgent(
      {
        prompt: "go",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        mode: "ask",
        signal: controller.signal,
        onApprovalRequest: () => {
          setTimeout(() => controller.abort(), 5);
          return new Promise(() => {}); // the user never answers
        },
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("cancelled");
    expect(toolPairErrors(session)).toEqual([]);
    await session.close();
  });

  it("does not keep streaming deltas in the outcome events", async () => {
    const session = await newSession();
    const seen: string[] = [];
    const outcome = await runAgent(
      {
        prompt: "go",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        onEvent: (e) => seen.push(e.type),
      },
      { modelClient: new ScriptedClient([{ text: "hello" }]), toolRegistry: registry },
    );
    expect(seen).toContain("assistant.delta");
    expect(outcome.events.some((e) => e.type === "assistant.delta")).toBe(false);
    await session.close();
  });
});
