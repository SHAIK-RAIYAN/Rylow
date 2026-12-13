import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { RylowEvent } from "@rylow/protocol";
import { defineToolContract } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent } from "../src/loop/agent-runner.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { ScriptedClient } from "./helpers/loop-harness.js";

describe("live tool output reaches the UI (P05-T09)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-tool-output-"));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it("onOutput chunks become tool.output.delta events that are not persisted", async () => {
    const registry = new ToolRegistry();
    registry.register({
      contract: defineToolContract({
        name: "streamer",
        description: "Streams output",
        inputSchema: z.object({}),
        outputSchema: z.unknown(),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: async (_input, ctx) => {
        ctx.onOutput?.("stdout", "line 1\n");
        ctx.onOutput?.("stderr", "warn\n");
        return { ok: true, data: "done" };
      },
    });
    const session = await SessionStore.create({
      projectRoot: tempDir,
      baseDir: tempDir,
      model: "mock/model",
    });
    const seen: RylowEvent[] = [];
    await runAgent(
      {
        prompt: "go",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        onEvent: (e) => seen.push(e),
      },
      {
        modelClient: new ScriptedClient([
          { toolCalls: [{ id: "t1", name: "streamer", args: {} }] },
          { text: "ok" },
        ]),
        toolRegistry: registry,
      },
    );
    const deltas = seen.filter((e) => e.type === "tool.output.delta");
    expect(deltas.map((e) => e.type === "tool.output.delta" && e.data)).toEqual([
      { callId: "t1", outputDelta: "line 1\n", stream: "stdout" },
      { callId: "t1", outputDelta: "warn\n", stream: "stderr" },
    ]);
    // Arrives before the tool completes.
    const firstDelta = seen.findIndex((e) => e.type === "tool.output.delta");
    const completed = seen.findIndex((e) => e.type === "tool.completed");
    expect(firstDelta).toBeLessThan(completed);
    expect(session.getEvents().some((e) => e.type === "tool.output.delta")).toBe(false);
    await session.close();
  });
});
