import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/loop/agent-runner.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { registerFakeTool, ScriptedClient, toolPairErrors } from "./helpers/loop-harness.js";

describe("doom-loop notice ordering (P04-T08)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-doom-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("appends the notice once, after every tool result of the turn", async () => {
    const registry = new ToolRegistry();
    // The repeated call finishes first; the other two finish later.
    registerFakeTool(registry, "read_file", "R0", {
      delayMs: () => 0,
    });
    registerFakeTool(registry, "grep", "R0", { delayMs: () => 20 });

    const same = (id: string) => ({ id, name: "read_file", args: { path: "same.ts" } });
    const client = new ScriptedClient([
      { toolCalls: [same("a1")] },
      { toolCalls: [same("a2")] },
      {
        toolCalls: [
          same("a3"), // third identical call: triggers the guard notice
          { id: "g1", name: "grep", args: { pattern: "x" } },
          { id: "g2", name: "grep", args: { pattern: "y" } },
        ],
      },
      { text: "Changing approach." },
    ]);
    const session = await SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });
    const outcome = await runAgent(
      { prompt: "look", projectRoot: tempDir, session, model: "mock/model" },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("done");

    const messages = session.getState().messages;
    const assistantIdx = messages.findIndex((m) =>
      m.content.some((b) => b.type === "tool_call" && b.id === "a3"),
    );
    const turn3 = messages.slice(assistantIdx, assistantIdx + 5);
    expect(turn3.map((m) => m.role)).toEqual(["assistant", "tool", "tool", "tool", "user"]);
    const notice = turn3[4]?.content[0];
    expect(notice?.type === "text" && notice.text).toContain("Repeated identical action");
    const noticeEvents = session
      .getEvents()
      .filter((e) => e.type === "user.message" && e.data.origin === "loop");
    expect(noticeEvents).toHaveLength(1);
    expect(toolPairErrors(session)).toEqual([]);
    await session.close();
  });
});
