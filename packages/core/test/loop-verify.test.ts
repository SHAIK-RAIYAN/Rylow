import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ApprovalMode, RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/loop/agent-runner.js";
import type { RunInput } from "../src/loop/types.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import {
  registerFakeTool,
  ScriptedClient,
  type ScriptedTurn,
  toolPairErrors,
} from "./helpers/loop-harness.js";

describe("verify-after-edit (P04-T06)", () => {
  let tempDir: string;
  let registry: ToolRegistry;
  let checkRuns: string[];
  let checkStatus: (kind: string) => string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-verify-"));
    registry = new ToolRegistry();
    checkRuns = [];
    checkStatus = () => "passed";
    registerFakeTool(registry, "write_file", "R1", {
      result: (a) => ({ path: a.path, created: false }),
    });
    registerFakeTool(registry, "run_check", "R2", {
      concurrencySafe: false,
      onExecute: (a) => checkRuns.push(String(a.kind)),
      result: (a) => ({ kind: a.kind, status: checkStatus(String(a.kind)), failures: [] }),
    });
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const edit = (id: string, file = "src/a.ts"): ScriptedTurn => ({
    toolCalls: [{ id, name: "write_file", args: { path: file, content: "x" } }],
  });

  async function run(
    session: SessionStore,
    turns: ScriptedTurn[],
    extra: Partial<RunInput> = {},
  ): Promise<{ status: string; events: RylowEvent[] }> {
    const events: RylowEvent[] = [];
    const outcome = await runAgent(
      {
        prompt: "task",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        mode: "auto-edit",
        onApprovalRequest: async () => ({ decision: "approve_once" }),
        onEvent: (e) => events.push(e),
        ...extra,
      },
      { modelClient: new ScriptedClient(turns), toolRegistry: registry },
    );
    return { status: outcome.status, events };
  }

  const newSession = () =>
    SessionStore.create({ projectRoot: tempDir, baseDir: tempDir, model: "mock/model" });

  it("verifies only runs that edited files; a later Q&A run runs no checks", async () => {
    const session = await newSession();
    const first = await run(session, [edit("w1"), { text: "edited" }]);
    expect(first.status).toBe("done");
    expect(checkRuns).toEqual(["typecheck", "test"]);

    checkRuns = [];
    const second = await run(session, [{ text: "The answer is 42." }]);
    expect(second.status).toBe("done");
    expect(checkRuns).toEqual([]);
    expect(toolPairErrors(session)).toEqual([]);
    await session.close();
  });

  it("re-editing a file changed by an earlier run verifies again", async () => {
    const session = await newSession();
    await run(session, [edit("w1"), { text: "edited" }]);
    checkRuns = [];
    await run(session, [edit("w2"), { text: "edited again" }]);
    expect(checkRuns).toEqual(["typecheck", "test"]);
    await session.close();
  });

  it("runs no checks once the mode is plan", async () => {
    const session = await newSession();
    let mode: ApprovalMode = "auto-edit";
    const { events } = await run(session, [edit("w1"), { text: "done" }], {
      getMode: () => mode,
      onEvent: (e) => {
        if (e.type === "tool.completed") mode = "plan";
      },
    });
    expect(checkRuns).toEqual([]);
    expect(events.some((e) => e.type === "tool.proposed" && e.data.name === "run_check")).toBe(
      false,
    );
    await session.close();
  });

  it("checks go through the normal tool path and emit proposed/completed events", async () => {
    const session = await newSession();
    const { events } = await run(session, [edit("w1"), { text: "edited" }]);
    const checkEvents = events
      .filter(
        (e) =>
          (e.type === "tool.proposed" || e.type === "tool.completed") &&
          e.data.name === "run_check",
      )
      .map((e) => e.type);
    expect(checkEvents).toEqual([
      "tool.proposed",
      "tool.completed",
      "tool.proposed",
      "tool.completed",
    ]);
    // Loop-run checks never enter the model history (no orphan tool results).
    expect(toolPairErrors(session)).toEqual([]);
    await session.close();
  });

  it("asks for approval like any R2 call and skips a declined check", async () => {
    const session = await newSession();
    let prompts = 0;
    const { status } = await run(session, [edit("w1"), { text: "edited" }], {
      onApprovalRequest: async () => {
        prompts += 1;
        return { decision: "deny" };
      },
    });
    expect(status).toBe("done");
    expect(prompts).toBe(2);
    expect(checkRuns).toEqual([]);
    await session.close();
  });

  it("feeds a failure back as a loop message and skips checks that are still fresh", async () => {
    const session = await newSession();
    let testRuns = 0;
    checkStatus = (kind) => (kind === "test" && ++testRuns === 1 ? "failed" : "passed");
    const { status, events } = await run(session, [
      edit("w1"),
      { text: "done" },
      { text: "fixed without editing" },
    ]);
    expect(status).toBe("done");
    // typecheck passed and no file changed since, so only test reruns.
    expect(checkRuns).toEqual(["typecheck", "test", "test"]);
    const feedback = events.find(
      (e) => e.type === "user.message" && e.data.text.startsWith("Verification failed"),
    );
    expect(feedback?.type === "user.message" && feedback.data.origin).toBe("loop");
    await session.close();
  });

  it("honors configured kinds and verifyOnFinish=false", async () => {
    const session = await newSession();
    await run(session, [edit("w1"), { text: "done" }], { checks: { kinds: ["lint"] } });
    expect(checkRuns).toEqual(["lint"]);
    checkRuns = [];
    await run(session, [edit("w2", "src/b.ts"), { text: "done" }], {
      checks: { verifyOnFinish: false },
    });
    expect(checkRuns).toEqual([]);
    await session.close();
  });

  it("stops with a Blocked report after maxFixAttempts failures", async () => {
    const session = await newSession();
    checkStatus = (kind) => (kind === "test" ? "failed" : "passed");
    const outcome = await runAgent(
      {
        prompt: "task",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        mode: "auto-edit",
        checks: { maxFixAttempts: 1 },
        onApprovalRequest: async () => ({ decision: "approve_once" }),
      },
      {
        modelClient: new ScriptedClient([edit("w1"), { text: "done" }, { text: "still done" }]),
        toolRegistry: registry,
      },
    );
    expect(outcome.status).toBe("blocked_checks");
    expect(outcome.finalAnswer).toContain("Blocked");
    expect(outcome.finalAnswer).toContain("test");
    await session.close();
  });
});
