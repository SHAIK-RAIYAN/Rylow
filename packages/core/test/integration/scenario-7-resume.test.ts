import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient } from "@rylow/ai";
import {
  findInterruptedToolCalls,
  resolveLatestSessionId,
  resumeSession,
  runAgent,
  SessionStore,
  ToolRegistry,
} from "@rylow/core";
import { generateEventId, type RylowEvent } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("Integration Scenario 7: Crash Recovery & Resume (M1-T21)", () => {
  let tmpDir: string;
  let workspaceRoot: string;
  let sessionsBaseDir: string;

  beforeEach(async () => {
    tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "rylow-resume-test-"));
    workspaceRoot = path.join(tmpDir, "workspace");
    sessionsBaseDir = path.join(tmpDir, "sessions");
    await fs.promises.mkdir(workspaceRoot, { recursive: true });
    await fs.promises.mkdir(sessionsBaseDir, { recursive: true });
  });

  afterEach(async () => {
    try {
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  it("Step 1: Identifies dangling tool calls when process terminated mid-execution", async () => {
    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      baseDir: sessionsBaseDir,
      model: "mock/scripted",
    });

    const sessionId = session.getState().meta.id;

    // 1. User message
    const userEvent: RylowEvent = {
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "user.message",
      data: { text: "Run analysis and update config" },
    };
    await session.append(userEvent);

    // 2. Assistant proposes 2 tool calls: call_1 (read_file) and call_2 (shell)
    const assistantEvent: RylowEvent = {
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "assistant.message",
      data: {
        content: [
          {
            type: "tool_call",
            id: "call_1",
            name: "read_file",
            args: { path: "package.json" },
          },
          {
            type: "tool_call",
            id: "call_2",
            name: "shell",
            args: { command: "npm test" },
          },
        ],
      },
    };
    await session.append(assistantEvent);

    // 3. Call 1 starts and completes successfully
    const call1Start: RylowEvent = {
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "tool.started",
      data: { callId: "call_1", name: "read_file", args: { path: "package.json" } },
    };
    const call1Done: RylowEvent = {
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "tool.completed",
      data: {
        callId: "call_1",
        name: "read_file",
        durationMs: 12,
        result: { content: "{}" },
      },
    };
    await session.append(call1Start);
    await session.append(call1Done);

    // 4. Call 2 starts, but process is crashed (kill -9) before tool.completed
    const call2Start: RylowEvent = {
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "tool.started",
      data: { callId: "call_2", name: "shell", args: { command: "npm test" } },
    };
    await session.append(call2Start);
    await session.fsync();

    // Verify findInterruptedToolCalls detects call_2 as dangling
    const dangling = findInterruptedToolCalls(session.getEvents());
    expect(dangling).toHaveLength(1);
    expect(dangling[0]).toEqual({ callId: "call_2", name: "shell" });
  });

  it("Step 2: resumeSession repairs interrupted calls and appends session.resumed", async () => {
    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      baseDir: sessionsBaseDir,
      model: "mock/scripted",
    });

    const sessionId = session.getState().meta.id;

    await session.append({
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "assistant.message",
      data: {
        content: [
          {
            type: "tool_call",
            id: "call_crashed",
            name: "shell",
            args: { command: "npm run build" },
          },
        ],
      },
    });

    await session.append({
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "tool.started",
      data: { callId: "call_crashed", name: "shell", args: {} },
    });
    await session.fsync();

    // Perform session recovery
    const res = await resumeSession({
      projectRoot: workspaceRoot,
      sessionId,
      baseDir: sessionsBaseDir,
    });

    expect(res.interruptedToolCalls).toHaveLength(1);
    expect(res.interruptedToolCalls[0]?.callId).toBe("call_crashed");
    expect(res.interruptedToolCalls[0]?.name).toBe("shell");

    // Verify events written to disk
    const reloadedEvents = res.session.getEvents();
    const failEvent = reloadedEvents.find((e) => e.type === "tool.failed");
    expect(failEvent).toBeDefined();
    if (failEvent && failEvent.type === "tool.failed") {
      expect(failEvent.data.callId).toBe("call_crashed");
      expect(failEvent.data.code).toBe("TOOL_INTERRUPTED");
      expect(failEvent.data.error).toContain("INTERRUPTED");
    }

    const resumedEvent = reloadedEvents.find((e) => e.type === "session.resumed");
    expect(resumedEvent).toBeDefined();

    // Verify pure fold state is valid and coherent
    const state = res.session.getState();
    expect(state.meta.id).toBe(sessionId);
    expect(state.messages.length).toBeGreaterThanOrEqual(1);
  });

  it("Step 3: Resumed session enables agent loop to proceed and model to safely re-check", async () => {
    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      baseDir: sessionsBaseDir,
      model: "mock/scripted",
    });

    const sessionId = session.getState().meta.id;

    // Simulate crash after tool call
    await session.append({
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "user.message",
      data: { text: "Build project" },
    });

    await session.append({
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "assistant.message",
      data: {
        content: [
          {
            type: "tool_call",
            id: "call_interrupted",
            name: "shell",
            args: { command: "npm run build" },
          },
        ],
      },
    });

    await session.append({
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type: "tool.started",
      data: { callId: "call_interrupted", name: "shell", args: {} },
    });
    await session.fsync();

    // Recover session
    const res = await resumeSession({
      projectRoot: workspaceRoot,
      sessionId,
      baseDir: sessionsBaseDir,
    });

    // Mock model that inspects conversation and acknowledges recovery
    let modelSawFailure = false;
    const mockModel: ModelClient = {
      async *stream(req) {
        // Verify that history contains the tool failure event so provider tool-call pairing is valid
        const historyText = JSON.stringify(req.messages);
        if (historyText.includes("INTERRUPTED")) {
          modelSawFailure = true;
        }

        const replyText =
          "Previous build command was interrupted. Checked status and ready to proceed.";
        yield { type: "start", model: "mock-model" };
        yield { type: "text.delta", text: replyText };
        yield {
          type: "end",
          stopReason: "end_turn",
          message: {
            role: "assistant",
            content: [{ type: "text", text: replyText }],
          },
        };
      },
    };

    // Run new turn on resumed session
    const registry = new ToolRegistry();
    const result = await runAgent(
      {
        prompt: "What is the status?",
        projectRoot: workspaceRoot,
        session: res.session,
      },
      {
        modelClient: mockModel,
        toolRegistry: registry,
      },
    );

    expect(result.status).toBe("done");
    expect(result.exitCode).toBe(0);
    expect(modelSawFailure).toBe(true);

    const latestEvents = res.session.getEvents();
    const lastAssistant = latestEvents.filter((e) => e.type === "assistant.message").pop();
    expect(lastAssistant).toBeDefined();
    if (lastAssistant && lastAssistant.type === "assistant.message") {
      const textBlock = lastAssistant.data.content.find((b) => b.type === "text");
      expect(textBlock && "text" in textBlock ? textBlock.text : "").toContain(
        "Previous build command was interrupted",
      );
    }
  });

  it("Step 4: resolveLatestSessionId picks the latest session by mtime", async () => {
    // Create first session
    const session1 = await SessionStore.create({
      projectRoot: workspaceRoot,
      baseDir: sessionsBaseDir,
      model: "mock/scripted",
    });
    const id1 = session1.getState().meta.id;
    await session1.append({
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: id1,
      agent: "main",
      type: "user.message",
      data: { text: "First" },
    });
    await session1.fsync();

    // Sleep briefly to ensure distinct mtime
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Create second session
    const session2 = await SessionStore.create({
      projectRoot: workspaceRoot,
      baseDir: sessionsBaseDir,
      model: "mock/scripted",
    });
    const id2 = session2.getState().meta.id;
    await session2.append({
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: id2,
      agent: "main",
      type: "user.message",
      data: { text: "Second" },
    });
    await session2.fsync();

    const resolved = await resolveLatestSessionId(workspaceRoot, sessionsBaseDir);
    expect(resolved).toBe(id2);
  });

  it("Step 5: Throws informative error when no previous sessions exist", async () => {
    const emptyWorkspace = path.join(tmpDir, "empty-workspace");
    await fs.promises.mkdir(emptyWorkspace, { recursive: true });

    await expect(
      resumeSession({
        projectRoot: emptyWorkspace,
        baseDir: sessionsBaseDir,
      }),
    ).rejects.toThrow("No previous sessions found");
  });
});
