import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/loop/agent-runner.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { registerFakeTool, ScriptedClient, toolPairErrors } from "./helpers/loop-harness.js";

describe("turn and cost budgets (P04-T07)", () => {
  let tempDir: string;
  let registry: ToolRegistry;
  let executed: number;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-budget-"));
    registry = new ToolRegistry();
    executed = 0;
    registerFakeTool(registry, "read_file", "R0", { onExecute: () => executed++ });
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const readTurn = (i: number) => ({
    toolCalls: [{ id: `r${i}`, name: "read_file", args: { path: `f${i}.ts` } }],
    costUsd: 0.4,
  });

  it("returns needs_input with a notice when the turn limit is reached", async () => {
    const session = await SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });
    const client = new ScriptedClient(Array.from({ length: 10 }, (_, i) => readTurn(i)));
    const outcome = await runAgent(
      { prompt: "go", projectRoot: tempDir, session, model: "mock/model", maxTurns: 2 },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("needs_input");
    expect(outcome.exitCode).toBe(3);
    const notice = 'Reached the turn limit (2). Say "continue" to keep going.';
    expect(outcome.finalAnswer).toBe(notice);
    const last = session.getState().messages.at(-1);
    expect(last?.role).toBe("assistant");
    expect(last?.content).toEqual([{ type: "text", text: notice }]);
    expect(toolPairErrors(session)).toEqual([]);
    await session.close();
  });

  it("defaults to 200 turns", async () => {
    const session = await SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });
    const client = new ScriptedClient(Array.from({ length: 60 }, (_, i) => readTurn(i)));
    const outcome = await runAgent(
      { prompt: "go", projectRoot: tempDir, session, model: "mock/model" },
      { modelClient: client, toolRegistry: registry },
    );
    // The old default of 50 would have stopped this 61-turn run.
    expect(outcome.status).toBe("done");
    expect(outcome.turns).toBe(61);
    await session.close();
  });

  it("stops with budget_exceeded once the run's cost passes maxCostUsd", async () => {
    const session = await SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });
    const client = new ScriptedClient(Array.from({ length: 10 }, (_, i) => readTurn(i)));
    const outcome = await runAgent(
      { prompt: "go", projectRoot: tempDir, session, model: "mock/model", maxCostUsd: 1 },
      { modelClient: client, toolRegistry: registry },
    );
    // $0.40 per turn: turns 1-2 run, turn 3 reaches $1.20 and its call is not executed.
    expect(outcome.status).toBe("budget_exceeded");
    expect(outcome.exitCode).toBe(5);
    expect(outcome.finalAnswer).toContain("over the $1 limit");
    expect(executed).toBe(2);
    expect(outcome.events.some((e) => e.type === "budget.exceeded")).toBe(true);
    expect(toolPairErrors(session)).toEqual([]);
    await session.close();
  });
});
