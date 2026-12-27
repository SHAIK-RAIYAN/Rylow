import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { defineToolContract } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent } from "../src/loop/agent-runner.js";
import { SessionStore } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { registerFakeTool, ScriptedClient } from "./helpers/loop-harness.js";

describe("tool call arguments", () => {
  let tempDir: string;
  let registry: ToolRegistry;
  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-args-"));
    registry = new ToolRegistry();
  });
  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });
  const newSession = () => SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });

  it("policy sees the repaired arguments, and execution gets the same ones", async () => {
    const seenByRisk: unknown[] = [];
    const executed: unknown[] = [];
    registry.register({
      contract: defineToolContract({
        name: "peek",
        description: "x",
        inputSchema: z.object({ limit: z.number() }),
        outputSchema: z.unknown(),
        risk: "R0",
        concurrencySafe: true,
        riskOf: (a) => {
          seenByRisk.push(a);
          return "R0";
        },
      }),
      execute: async (a) => {
        executed.push(a);
        return { ok: true, data: "ok" };
      },
    });
    const client = new ScriptedClient([
      { toolCalls: [{ id: "c1", name: "peek", args: { limit: "5" } }] },
      { text: "done" },
    ]);
    const session = await newSession();
    await runAgent(
      { prompt: "go", projectRoot: tempDir, session, model: "mock/model" },
      { modelClient: client, toolRegistry: registry },
    );
    expect(seenByRisk[0]).toEqual({ limit: 5 });
    expect(executed).toEqual([{ limit: 5 }]);
  });

  it("maps a wrong tool name to the real tool", async () => {
    let ran = 0;
    registerFakeTool(registry, "shell", "R0", { onExecute: () => ran++ });
    const client = new ScriptedClient([
      { toolCalls: [{ id: "c1", name: "bash", args: { command: "ls" } }] },
      { text: "done" },
    ]);
    const session = await newSession();
    await runAgent(
      { prompt: "go", projectRoot: tempDir, session, model: "mock/model" },
      { modelClient: client, toolRegistry: registry },
    );
    expect(ran).toBe(1);
  });

  it("answers unparseable arguments with a clear error and does not run the tool", async () => {
    let ran = 0;
    registerFakeTool(registry, "read_file", "R0", { onExecute: () => ran++ });
    let call = 0;
    const client: ModelClient = {
      async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
        call++;
        yield { type: "start", model: req.model.id };
        if (call === 1) {
          yield { type: "tool_call.start", index: 0, id: "c1", name: "read_file" };
          yield { type: "tool_call.end", index: 0, args: {}, argsRaw: '{"path": "a', valid: false };
          yield {
            type: "end",
            stopReason: "tool_use",
            message: {
              role: "assistant",
              content: [{ type: "tool_call", id: "c1", name: "read_file", args: {} }],
            },
          };
        } else {
          yield { type: "text.delta", text: "ok" };
          yield {
            type: "end",
            stopReason: "end_turn",
            message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
          };
        }
      },
    };
    const session = await newSession();
    await runAgent(
      { prompt: "go", projectRoot: tempDir, session, model: "mock/model" },
      { modelClient: client, toolRegistry: registry },
    );
    expect(ran).toBe(0);
    const failed = session.getEvents().find((e) => e.type === "tool.failed");
    expect(failed?.type === "tool.failed" && failed.data.error).toMatch(
      /arguments were not valid JSON.*resend the call with valid JSON/,
    );
  });
});
