import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/loop/agent-runner.js";
import { Orchestrator } from "../src/orchestrator/orchestrator.js";
import { SessionStore } from "../src/session/store.js";
import { ToolExecutor } from "../src/tools/executor.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { registerFakeTool, ScriptedClient, toolPairErrors } from "./helpers/loop-harness.js";

describe("session store under parallel tool calls (P04-T01)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-concurrency-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("writes every event exactly once, in emit order, for 8 parallel read_file calls", async () => {
    const registry = new ToolRegistry();
    registerFakeTool(registry, "read_file", "R0", {
      delayMs: () => Math.floor(Math.random() * 15),
    });
    const calls = Array.from({ length: 8 }, (_, i) => ({
      id: `call_${i}`,
      name: "read_file",
      args: { path: `f${i}.ts` },
    }));
    const client = new ScriptedClient([{ toolCalls: calls }, { text: "All read." }]);

    const session = await SessionStore.create({
      projectRoot: tempDir,
      baseDir: tempDir,
      model: "mock/model",
    });
    const persisted: RylowEvent[] = [];
    const outcome = await runAgent(
      {
        prompt: "read all files",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        mode: "auto",
        onEvent: (e) => {
          if (e.type !== "assistant.delta") persisted.push(e);
        },
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("done");
    await session.close();

    const projectId = session.getState().meta.projectId;
    const reopened = await SessionStore.open({
      projectId,
      sessionId: session.sessionId,
      baseDir: tempDir,
    });
    const ids = reopened.getEvents().map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Disk order is the order the loop emitted them (session.started first).
    expect(ids.slice(1)).toEqual(persisted.map((e) => e.id));
    const completed = reopened.getEvents().filter((e) => e.type === "tool.completed");
    expect(completed).toHaveLength(8);
    expect(toolPairErrors(reopened)).toEqual([]);
    await reopened.close();
  });

  it("serializes concurrent appends and flushes without losing or duplicating lines", async () => {
    const session = await SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });
    const sessionId = session.sessionId;
    const events: RylowEvent[] = Array.from({ length: 50 }, (_, i) => ({
      v: 1,
      id: `evt_01J00000000000000000000${String(i).padStart(3, "0")}`.slice(0, 30),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: i % 3 === 0 ? "turn.completed" : "user.message",
      data: i % 3 === 0 ? { turnId: `t${i}`, status: "success" } : { text: `m${i}` },
    })) as RylowEvent[];
    await Promise.all(events.map((e) => session.append(e)));
    await session.close();

    const raw = await fs.readFile(session.eventsPath, "utf8");
    const lines = raw.trim().split("\n");
    expect(lines).toHaveLength(51);
    expect(lines.slice(1).map((l) => JSON.parse(l).id)).toEqual(events.map((e) => e.id));
  });

  it("honors maxConcurrency and awaits async callbacks", async () => {
    const registry = new ToolRegistry();
    let active = 0;
    let peak = 0;
    registry.register({
      contract: {
        name: "slow_read",
        description: "slow",
        inputSchema: { safeParse: (v: unknown) => ({ success: true, data: v }) } as never,
        outputSchema: {} as never,
        risk: "R0",
        concurrencySafe: true,
      },
      execute: async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 10));
        active -= 1;
        return { ok: true, data: "x" };
      },
    });
    const session = await SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });
    const executor = new ToolExecutor(registry, { maxConcurrency: 2 });
    const completedInCallback: string[] = [];
    const results = await executor.executeAll(
      Array.from({ length: 6 }, (_, i) => ({
        callId: `c${i}`,
        name: "slow_read",
        args: {},
        risk: "R0" as const,
        concurrencySafe: true,
      })),
      session,
      tempDir,
      new AbortController().signal,
      undefined,
      async (r) => {
        await new Promise((res) => setTimeout(res, 1));
        completedInCallback.push(r.callId);
      },
    );
    expect(peak).toBe(2);
    expect(results).toHaveLength(6);
    // Every callback finished before executeAll resolved.
    expect(completedInCallback).toHaveLength(6);
    await session.close();
  });

  it("reports a failed orchestrator append as a warning instead of dropping it", async () => {
    const warnings: string[] = [];
    const failingStore = {
      append: () => Promise.reject(new Error("disk full")),
    } as unknown as SessionStore;
    const orchestrator = new Orchestrator({
      sessionStore: failingStore,
      workspaceRoot: tempDir,
      onWarning: (m) => warnings.push(m),
    });
    (orchestrator as unknown as { emitEvent: (t: string, d: object) => void }).emitEvent(
      "agent.progress",
      { agentId: "a1" },
    );
    await new Promise((r) => setTimeout(r, 5));
    expect(warnings).toEqual([
      expect.stringContaining("Failed to record agent.progress in the session: disk full"),
    ]);
  });
});
