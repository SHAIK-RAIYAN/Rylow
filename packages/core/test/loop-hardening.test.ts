import { getEventListeners } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { RylowEvent } from "@rylow/protocol";
import { defineToolContract } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runAgent } from "../src/loop/agent-runner.js";
import { DoomLoopGuard, readCheckOutcome } from "../src/loop/guards.js";
import { SessionStore } from "../src/session/store.js";
import { coerceToolArgs } from "../src/tools/coerce.js";
import { capToolOutput, ToolExecutor } from "../src/tools/executor.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { registerFakeTool, ScriptedClient, toolPairErrors } from "./helpers/loop-harness.js";

describe("DoomLoopGuard", () => {
  it("forgives an old warning after a calm stretch", () => {
    const g = new DoomLoopGuard();
    for (let i = 0; i < 2; i++) g.recordCall("grep", { q: "x" }, true, "r");
    expect(g.recordCall("grep", { q: "x" }, true, "r").systemNotice).toBeTruthy();
    for (let i = 0; i < 9; i++) g.recordCall("read_file", { path: `f${i}` }, true, `r${i}`);
    for (let i = 0; i < 2; i++) g.recordCall("grep", { q: "y" }, true, "r");
    const third = g.recordCall("grep", { q: "y" }, true, "r");
    expect(third.blocked).toBe(false);
    expect(third.systemNotice).toBeTruthy();
  });

  it("does not call the same read a loop when its result changed", () => {
    const g = new DoomLoopGuard();
    let last = { triggered: false } as { triggered: boolean };
    for (let i = 0; i < 4; i++) last = g.recordCall("read_file", { path: "a" }, true, `v${i}`);
    expect(last.triggered).toBe(false);
  });

  it("counts failed checks (run_check answers ok:true)", () => {
    expect(readCheckOutcome('{"status":"failed","failures":[]}').outcome).toBe("failed");
    expect(readCheckOutcome('{"status":"passed"}').outcome).toBe("passed");
    // Cut by the size cap: not valid JSON, status still readable.
    expect(readCheckOutcome('{"status":"failed","failures":[{"message":"x…').outcome).toBe(
      "failed",
    );
    expect(readCheckOutcome("garbage").outcome).toBe("unknown");
  });
});

describe("tool output cap", () => {
  it("cuts by bytes and never inside a character", async () => {
    const text = "😀".repeat(20000); // 80 KB, surrogate pairs
    const out = await capToolOutput(text, { saveArtifact: async () => "a1" }, 32 * 1024);
    expect(out.artifactId).toBe("a1");
    expect(out.content).not.toContain("�");
    expect(Buffer.byteLength(out.content, "utf8")).toBeLessThan(32 * 1024);
  });

  it("honors a smaller cap", async () => {
    const out = await capToolOutput("x".repeat(5000), { saveArtifact: async () => "a2" }, 2048);
    expect(out.artifactId).toBe("a2");
  });
});

describe("registry hints", () => {
  it("suggests only close names", () => {
    const registry = new ToolRegistry();
    registerFakeTool(registry, "read_file", "R0");
    registerFakeTool(registry, "grep", "R0");
    expect(registry.findNearestNames("read_fil")).toEqual(["read_file"]);
    expect(registry.findNearestNames("bash")).toEqual([]);
  });
});

describe("loop hardening", () => {
  let tempDir: string;
  let registry: ToolRegistry;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-harden-"));
    registry = new ToolRegistry();
  });
  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const newSession = () => SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });

  it("a riskOf that throws on bad args does not crash the run", async () => {
    registry.register({
      contract: defineToolContract({
        name: "needs_path",
        description: "x",
        inputSchema: z.object({ path: z.string() }),
        outputSchema: z.unknown(),
        risk: "R0",
        concurrencySafe: true,
        riskOf: (args) => ((args as { path: string }).path.startsWith("/") ? "R1" : "R0"),
      }),
      execute: async () => ({ ok: true, data: "ok" }),
    });
    const client = new ScriptedClient([
      { toolCalls: [{ id: "c1", name: "needs_path", args: {} }] },
      { text: "fixed" },
    ]);
    const session = await newSession();
    const outcome = await runAgent(
      { prompt: "go", projectRoot: tempDir, session, model: "mock/model", mode: "auto-edit" },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("done");
    const failed = session.getEvents().find((e) => e.type === "tool.failed");
    expect(failed && failed.type === "tool.failed" && failed.data.code).toBe("TOOL_INVALID_INPUT");
  });

  it("a run that ends with an empty message keeps the model's summary (CLI-R09)", async () => {
    registerFakeTool(registry, "read_file", "R0");
    // Gemini writes the summary next to its last tool call, then ends with nothing.
    const client = new ScriptedClient([
      {
        text: "Fixed: add() subtracted. Tests pass.",
        toolCalls: [{ id: "r1", name: "read_file", args: { path: "a.ts" } }],
      },
      { text: "" },
    ]);
    const session = await newSession();
    const outcome = await runAgent(
      { prompt: "go", projectRoot: tempDir, session, model: "mock/model" },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("done");
    expect(outcome.finalAnswer).toBe("Fixed: add() subtracted. Tests pass.");
  });

  it("a parallel batch shares one abort listener on the turn signal (CLI-R04)", async () => {
    const ac = new AbortController();
    let peak = 0;
    // Like grep spawning ripgrep: the tool attaches its own abort listener to the signal it gets.
    registry.register({
      contract: defineToolContract({
        name: "read_file",
        description: "x",
        inputSchema: z.object({ path: z.string() }),
        outputSchema: z.unknown(),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: async (_input, ctx) => {
        const onAbort = () => undefined;
        ctx.signal?.addEventListener("abort", onAbort);
        peak = Math.max(peak, getEventListeners(ac.signal, "abort").length);
        await new Promise((r) => setTimeout(r, 20));
        ctx.signal?.removeEventListener("abort", onAbort);
        return { ok: true, data: "ok" };
      },
    });
    const calls = Array.from({ length: 12 }, (_, i) => ({
      id: `r${i}`,
      name: "read_file",
      args: { path: `f${i}.ts` },
    }));
    const warnings: Error[] = [];
    const onWarning = (w: Error) => warnings.push(w);
    process.on("warning", onWarning);
    try {
      const session = await newSession();
      await runAgent(
        { prompt: "go", projectRoot: tempDir, session, model: "mock/model", signal: ac.signal },
        {
          modelClient: new ScriptedClient([{ toolCalls: calls }, { text: "done" }]),
          toolRegistry: registry,
        },
      );
      await new Promise((r) => setImmediate(r));
    } finally {
      process.off("warning", onWarning);
    }
    // Before: two listeners per call in flight on the turn signal (16 with 8 at once).
    expect(peak).toBeLessThanOrEqual(4);
    expect(warnings.filter((w) => w.name === "MaxListenersExceededWarning")).toEqual([]);
  });

  it("invalid arguments are refused before the user is asked to approve (UX5-S02)", async () => {
    let ran = 0;
    registry.register({
      contract: defineToolContract({
        name: "edit_thing",
        description: "x",
        inputSchema: z.object({ path: z.string(), edits: z.array(z.string()) }),
        outputSchema: z.unknown(),
        risk: "R1",
        concurrencySafe: false,
      }),
      execute: async () => {
        ran += 1;
        return { ok: true, data: "ok" };
      },
    });
    const client = new ScriptedClient([
      { toolCalls: [{ id: "c1", name: "edit_thing", args: { path: "a.ts" } }] },
      { toolCalls: [{ id: "c2", name: "edit_thing", args: { path: "a.ts", edits: ["x"] } }] },
      { text: "done" },
    ]);
    const asked: string[] = [];
    const session = await newSession();
    const outcome = await runAgent(
      {
        prompt: "go",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        mode: "ask",
        onApprovalRequest: async (req) => {
          asked.push(req.callId);
          return { decision: "approve_once" };
        },
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("done");
    // Only the valid call reached the approval prompt, and only it ran.
    expect(asked).toEqual(["c2"]);
    expect(ran).toBe(1);
    const failed = session.getEvents().find((e) => e.type === "tool.failed");
    expect(failed?.type === "tool.failed" && failed.data.callId).toBe("c1");
    expect(failed?.type === "tool.failed" && failed.data.code).toBe("TOOL_INVALID_INPUT");
    expect(failed?.type === "tool.failed" && failed.data.error).toContain("edits");
    expect(toolPairErrors(session)).toEqual([]);
  });

  it("a throwing onEvent sink does not abort the run", async () => {
    const client = new ScriptedClient([{ text: "hello there" }]);
    const session = await newSession();
    const outcome = await runAgent(
      {
        prompt: "explain things",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        onEvent: () => {
          throw new Error("ui bug");
        },
      },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("done");
  });

  it("a refusal is an error, not a finished answer, and its tool calls do not run", async () => {
    let ran = 0;
    registerFakeTool(registry, "read_file", "R0", { onExecute: () => ran++ });
    const client = new ScriptedClient([
      {
        text: "I can't help.",
        stopReason: "refusal",
        toolCalls: [{ id: "c1", name: "read_file", args: { path: "a" } }],
      },
    ]);
    const session = await newSession();
    const outcome = await runAgent(
      { prompt: "do it", projectRoot: tempDir, session, model: "mock/model" },
      { modelClient: client, toolRegistry: registry },
    );
    expect(outcome.status).toBe("error");
    expect(ran).toBe(0);
    expect(toolPairErrors(session)).toEqual([]);
  });

  it("warns when the requested effort cannot be applied", async () => {
    const client = new ScriptedClient([{ text: "ok" }]);
    const session = await newSession();
    const events: RylowEvent[] = [];
    await runAgent(
      {
        prompt: "explain things",
        projectRoot: tempDir,
        session,
        model: "mock/model",
        effort: "high",
        onEvent: (e) => events.push(e),
      },
      { modelClient: client, toolRegistry: registry },
    );
    const warn = events.find(
      (e) =>
        e.type === "error.raised" && /Effort "high" was not applied/.test(e.data.error.userMessage),
    );
    expect(warn).toBeTruthy();
  });

  it("writes results in call order even when a later call finishes first", async () => {
    registerFakeTool(registry, "slow", "R0", { delayMs: () => 40 });
    registerFakeTool(registry, "fast", "R0", { delayMs: () => 0 });
    const client = new ScriptedClient([
      {
        toolCalls: [
          { id: "s", name: "slow", args: {} },
          { id: "f", name: "fast", args: {} },
        ],
      },
      { text: "done" },
    ]);
    const session = await newSession();
    await runAgent(
      { prompt: "go", projectRoot: tempDir, session, model: "mock/model" },
      { modelClient: client, toolRegistry: registry },
    );
    const results = session
      .getState()
      .messages.filter((m) => m.role === "tool")
      .map((m) => (m.content[0] as { toolCallId: string }).toolCallId);
    expect(results).toEqual(["s", "f"]);
    expect(toolPairErrors(session)).toEqual([]);
  });
});

describe("ToolExecutor", () => {
  let tempDir: string;
  let session: SessionStore;
  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-exec-"));
    session = await SessionStore.create({ projectRoot: tempDir, baseDir: tempDir });
  });
  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const call = (callId: string, name: string) => ({
    callId,
    name,
    args: {},
    risk: "R0" as const,
    concurrencySafe: true,
  });

  it("stops waiting for a tool that ignores the abort signal", async () => {
    const registry = new ToolRegistry();
    registry.register({
      contract: defineToolContract({
        name: "hang",
        description: "x",
        inputSchema: z.record(z.string(), z.unknown()),
        outputSchema: z.unknown(),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: () => new Promise(() => undefined),
    });
    const ac = new AbortController();
    const exec = new ToolExecutor(registry);
    const p = exec.executeAll([call("h", "hang")], session, tempDir, ac.signal);
    setTimeout(() => ac.abort(), 20);
    const [res] = await p;
    expect(res?.cancelled).toBe(true);
  });

  it("survives a tool that rejects with undefined", async () => {
    const registry = new ToolRegistry();
    registry.register({
      contract: defineToolContract({
        name: "boom",
        description: "x",
        inputSchema: z.record(z.string(), z.unknown()),
        outputSchema: z.unknown(),
        risk: "R0",
        concurrencySafe: true,
      }),
      execute: () => Promise.reject(undefined),
    });
    const exec = new ToolExecutor(registry);
    const [res] = await exec.executeAll(
      [call("b", "boom")],
      session,
      tempDir,
      new AbortController().signal,
    );
    expect(res?.code).toBe("TOOL_FAILED");
  });

  it("starts no new call after a callback fails, and rethrows", async () => {
    const registry = new ToolRegistry();
    let started = 0;
    registerFakeTool(registry, "t", "R0", { onExecute: () => started++ });
    const exec = new ToolExecutor(registry, { maxConcurrency: 1 });
    await expect(
      exec.executeAll(
        [call("1", "t"), call("2", "t"), call("3", "t")],
        session,
        tempDir,
        new AbortController().signal,
        undefined,
        () => {
          throw new Error("sink");
        },
      ),
    ).rejects.toThrow("sink");
    expect(started).toBe(1);
  });

  it("does not announce calls that are cancelled before they start", async () => {
    const registry = new ToolRegistry();
    registerFakeTool(registry, "t", "R0");
    const ac = new AbortController();
    ac.abort();
    const started: string[] = [];
    const exec = new ToolExecutor(registry);
    await exec.executeAll([call("1", "t")], session, tempDir, ac.signal, (c) => {
      started.push(c.callId);
    });
    expect(started).toEqual([]);
  });
});

describe("argument repair", () => {
  const schema = z.object({
    path: z.string(),
    limit: z.number().optional(),
    all: z.boolean().optional(),
    files: z.array(z.string()).optional(),
  });

  it("fixes stringly typed values", () => {
    expect(
      coerceToolArgs(schema, { path: "a", limit: "20", all: "true", files: '["x","y"]' }),
    ).toEqual({ path: "a", limit: 20, all: true, files: ["x", "y"] });
  });

  it("wraps a single value into a list and parses a JSON string of arguments", () => {
    expect(coerceToolArgs(schema, { path: "a", files: "x" })).toEqual({ path: "a", files: ["x"] });
    expect(coerceToolArgs(schema, '{"path":"b"}')).toEqual({ path: "b" });
  });

  it("leaves real mistakes alone", () => {
    expect(coerceToolArgs(schema, { limit: "many" })).toEqual({ limit: "many" });
  });
});
