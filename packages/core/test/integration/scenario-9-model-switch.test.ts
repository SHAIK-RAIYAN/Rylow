import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { runAgent, SessionStore, ToolRegistry } from "@rylow/core";
import { type CanonicalMessage, defineToolContract } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

describe("Integration Scenario 9: Model Switch Mid-Session (M2-T10)", () => {
  let tmpDir: string;
  let workspaceRoot: string;
  let sessionsBaseDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-model-switch-"));
    workspaceRoot = path.join(tmpDir, "workspace");
    sessionsBaseDir = path.join(tmpDir, "sessions");
    await fs.mkdir(workspaceRoot, { recursive: true });
    await fs.mkdir(sessionsBaseDir, { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("switches model mid-session across provider families, preserving tool pairs and dropping foreign reasoning with a note", async () => {
    // Write test file in workspace
    await fs.writeFile(
      path.join(workspaceRoot, "config.json"),
      JSON.stringify({ port: 3000, host: "localhost" }),
    );

    // Create custom read tool
    const readContract = defineToolContract({
      name: "read_file",
      description: "Reads file content",
      inputSchema: z.object({ path: z.string() }),
      outputSchema: z.object({ content: z.string() }),
      risk: "R0",
      concurrencySafe: true,
    });

    const registry = new ToolRegistry();
    registry.register({
      contract: readContract,
      execute: async (inp: { path: string }) => {
        const full = path.join(workspaceRoot, inp.path);
        const content = await fs.readFile(full, "utf-8");
        return { ok: true, data: { content } };
      },
    });

    // Create session initially on Anthropic family model
    const session = await SessionStore.create({
      projectRoot: workspaceRoot,
      baseDir: sessionsBaseDir,
      model: "anthropic/claude-3-5-sonnet",
      mode: "ask",
    });

    const capturedRequests: NormalizedRequest[] = [];

    // Scripted model client that answers Turn 1 on Claude and Turn 2 on OpenAI
    const mockClient: ModelClient = {
      async *stream(req: NormalizedRequest): AsyncIterable<StreamEvent> {
        capturedRequests.push(req);

        if (req.model.id === "anthropic/claude-3-5-sonnet") {
          // Turn 1 on Claude: produces thinking/reasoning and calls read_file
          yield {
            type: "reasoning.delta",
            text: "Inspecting config for port settings",
          };
          yield {
            type: "reasoning.done",
            block: {
              type: "reasoning",
              text: "Inspecting config for port settings",
              opaque: "claude_opaque_sig_987",
              provider: "anthropic",
              model: "anthropic/claude-3-5-sonnet",
            },
          };
          yield {
            type: "tool_call.start",
            callId: "call_read_cfg",
            toolName: "read_file",
          };
          yield {
            type: "tool_call.args",
            callId: "call_read_cfg",
            argsText: JSON.stringify({ path: "config.json" }),
          };
          yield {
            type: "tool_call.done",
            callId: "call_read_cfg",
          };
          yield {
            type: "text.done",
            text: "Let me check the configuration file first.",
          };
          yield {
            type: "end",
            stopReason: "tool_use",
            message: {
              role: "assistant",
              content: [
                {
                  type: "reasoning",
                  text: "Inspecting config for port settings",
                  opaque: "claude_opaque_sig_987",
                  provider: "anthropic",
                  model: "anthropic/claude-3-5-sonnet",
                },
                {
                  type: "text",
                  text: "Let me check the configuration file first.",
                },
                {
                  type: "tool_call",
                  id: "call_read_cfg",
                  name: "read_file",
                  args: { path: "config.json" },
                },
              ],
            },
          };
        } else if (req.model.id === "openai/gpt-4o") {
          // Turn 2 on GPT-4o: produces final answer
          yield {
            type: "text.delta",
            text: "Config has port 3000 and host localhost.",
          };
          yield {
            type: "text.done",
            text: "Config has port 3000 and host localhost.",
          };
          yield {
            type: "end",
            stopReason: "end_turn",
            message: {
              role: "assistant",
              content: [
                {
                  type: "text",
                  text: "Config has port 3000 and host localhost.",
                },
              ],
            },
          };
        }
      },
    };

    // 1. Run Turn 1 on Anthropic model
    const outcome1 = await runAgent(
      {
        session,
        projectRoot: workspaceRoot,
        prompt: "What port is configured?",
        model: "anthropic/claude-3-5-sonnet",
        mode: "ask",
        maxTurns: 1,
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(outcome1.status).toBe("needs_input"); // turn limit (P04-T07)

    // Verify turn 1 messages contain tool_call and matching tool_result
    const events = session.getEvents();
    expect(events.some((e) => e.type === "tool.started")).toBe(true);
    expect(events.some((e) => e.type === "tool.completed")).toBe(true);

    // 2. Switch model mid-session to OpenAI family (gpt-4o)
    const outcome2 = await runAgent(
      {
        session,
        projectRoot: workspaceRoot,
        prompt: "Summarize the findings",
        model: "openai/gpt-4o",
        mode: "ask",
        maxTurns: 1,
      },
      {
        modelClient: mockClient,
        toolRegistry: registry,
      },
    );

    expect(outcome2.status).toBe("done");

    // 3. Verify model.switched event was recorded
    const allEvents = session.getEvents();
    const switchEvent = allEvents.find((e) => e.type === "model.switched");
    expect(switchEvent).toBeDefined();
    if (switchEvent && "data" in switchEvent) {
      expect(switchEvent.data.previousModel).toBe("anthropic/claude-3-5-sonnet");
      expect(switchEvent.data.newModel).toBe("openai/gpt-4o");
    }

    // 4. Inspect the request sent to GPT-4o (Turn 2)
    const turn2Req = capturedRequests[capturedRequests.length - 1];
    expect(turn2Req).toBeDefined();
    if (!turn2Req) return;

    // A. Foreign opaque reasoning block must be dropped from messages
    const hasReasoningBlock = turn2Req.messages.some((m: CanonicalMessage) =>
      m.content.some((b) => b.type === "reasoning"),
    );
    expect(hasReasoningBlock).toBe(false);

    // B. Prior reasoning summary note must be present
    const hasReasoningNote = turn2Req.messages.some((m: CanonicalMessage) =>
      m.content.some(
        (b) =>
          b.type === "text" &&
          b.text.includes("[prior reasoning summary: Inspecting config for port settings]"),
      ),
    );
    expect(hasReasoningNote).toBe(true);

    // C. Tool-call and tool-result pairing integrity must be strictly intact
    const assistantToolCallMsg = turn2Req.messages.find(
      (m: CanonicalMessage) =>
        m.role === "assistant" && m.content.some((b) => b.type === "tool_call"),
    );
    const toolResultMsg = turn2Req.messages.find(
      (m: CanonicalMessage) => m.role === "tool" && m.content.some((b) => b.type === "tool_result"),
    );

    expect(assistantToolCallMsg).toBeDefined();
    expect(toolResultMsg).toBeDefined();

    const callBlock = assistantToolCallMsg?.content.find((b) => b.type === "tool_call");
    const resultBlock = toolResultMsg?.content.find((b) => b.type === "tool_result");

    expect(callBlock).toBeDefined();
    expect(resultBlock).toBeDefined();
    if (callBlock?.type === "tool_call" && resultBlock?.type === "tool_result") {
      expect(callBlock.id).toBe("call_read_cfg");
      expect(resultBlock.toolCallId).toBe("call_read_cfg");
      expect(callBlock.name).toBe("read_file");
      expect(resultBlock.name).toBe("read_file");
    }
  });
});
