import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  ACP_METHODS,
  AcpAgentServer,
  type AcpInitializeResult,
  type AcpRequestPermissionParams,
  type AcpSessionLoadResult,
  type AcpSessionNewResult,
  type AcpSessionPromptResult,
  type AcpTurnRunner,
  type AcpUpdateNotification,
  JSON_RPC_ERRORS,
  JsonRpcConnection,
} from "../src/acp/index.js";

describe("ACP (Agent Client Protocol) v1 Integration", () => {
  function setupTestClientServer(turnRunner?: AcpTurnRunner) {
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();

    const server = new AcpAgentServer(clientToServer, serverToClient, {
      agentName: "rylow-test",
      agentVersion: "0.1.0-test",
      turnRunner,
    });

    const client = new JsonRpcConnection(serverToClient, clientToServer);

    return { server, client, clientToServer, serverToClient };
  }

  it("handles initialize and advertises capabilities", async () => {
    const { server, client } = setupTestClientServer();

    const res = await client.sendRequest<AcpInitializeResult>(ACP_METHODS.INITIALIZE, {
      protocolVersion: 1,
      clientInfo: { name: "zed", version: "0.140.0" },
    });

    expect(res.protocolVersion).toBe(1);
    expect(res.agentInfo.name).toBe("rylow-test");
    expect(res.agentCapabilities.loadSession).toBe(true);
    expect(res.agentCapabilities.promptCapabilities.embeddedContext).toBe(true);
    expect(res.authMethods.length).toBeGreaterThan(0);

    server.close();
    client.close();
  });

  it("handles authenticate by pointing to external CLI / env setup", async () => {
    const { server, client } = setupTestClientServer();

    const res = await client.sendRequest<{ success: boolean; message: string }>(
      ACP_METHODS.AUTHENTICATE,
      {},
    );
    expect(res.success).toBe(false);
    expect(res.message).toContain("rylow auth login");

    server.close();
    client.close();
  });

  it("creates session, sets mode, and rejects yolo mode", async () => {
    const { server, client } = setupTestClientServer();

    const newRes = await client.sendRequest<AcpSessionNewResult>(ACP_METHODS.SESSION_NEW, {
      cwd: "/workspace/project",
    });
    expect(newRes.sessionId).toBeDefined();

    // Valid modes: plan, ask, auto-edit, auto
    const modeRes = await client.sendRequest<{ mode: string }>(ACP_METHODS.SESSION_SET_MODE, {
      sessionId: newRes.sessionId,
      mode: "ask",
    });
    expect(modeRes.mode).toBe("ask");

    // Invalid mode yolo must be rejected
    await expect(
      client.sendRequest(ACP_METHODS.SESSION_SET_MODE, {
        sessionId: newRes.sessionId,
        mode: "yolo",
      }),
    ).rejects.toThrow();

    server.close();
    client.close();
  });

  it("streams prompt updates, tool calls, and finishes with end_turn", async () => {
    const updates: AcpUpdateNotification[] = [];

    const mockRunner: AcpTurnRunner = async (prompt, ctx) => {
      // 1. Message delta
      ctx.emitUpdate({
        updateType: "agent_message_delta",
        delta: { text: `Thinking about: ${prompt}` },
      });

      // 2. Tool call started
      ctx.emitUpdate({
        updateType: "tool_call_started",
        toolCall: { id: "tc_1", name: "read_file", kind: "read", input: { path: "main.ts" } },
      });

      // 3. Tool call completed
      ctx.emitUpdate({
        updateType: "tool_call_completed",
        toolCall: { id: "tc_1", name: "read_file", output: "console.log(42);" },
      });

      return { stopReason: "end_turn" };
    };

    const { server, client } = setupTestClientServer(mockRunner);

    client.onNotification(ACP_METHODS.SESSION_UPDATE, (params) => {
      updates.push(params as AcpUpdateNotification);
    });

    const sessionRes = await client.sendRequest<AcpSessionNewResult>(ACP_METHODS.SESSION_NEW, {
      cwd: "/work",
    });
    const promptRes = await client.sendRequest<AcpSessionPromptResult>(ACP_METHODS.SESSION_PROMPT, {
      sessionId: sessionRes.sessionId,
      prompt: "inspect main.ts",
    });

    expect(promptRes.stopReason).toBe("end_turn");
    expect(updates.length).toBe(3);
    expect(updates[0]?.updateType).toBe("agent_message_delta");
    expect(updates[1]?.updateType).toBe("tool_call_started");
    expect(updates[2]?.updateType).toBe("tool_call_completed");

    server.close();
    client.close();
  });

  it("delegates approval request to client via session/request_permission", async () => {
    let clientAskedForPermission = false;

    const mockRunner: AcpTurnRunner = async (_prompt, ctx) => {
      const permResult = await ctx.requestPermission({
        toolCall: {
          id: "tc_rm",
          name: "shell",
          input: { command: "rm -rf dist" },
          risk: "R3",
          reason: "Destructive deletion",
        },
        options: ["approve_once", "approve_session", "reject"],
      });

      if (permResult.outcome === "approved") {
        ctx.emitUpdate({
          updateType: "tool_call_completed",
          toolCall: { id: "tc_rm", name: "shell", output: "Cleaned dist" },
        });
      }

      return { stopReason: "end_turn" };
    };

    const { server, client } = setupTestClientServer(mockRunner);

    // Client handles permission request from server
    client.onRequest(ACP_METHODS.REQUEST_PERMISSION, async (params: unknown) => {
      clientAskedForPermission = true;
      const p = params as AcpRequestPermissionParams;
      expect(p.toolCall.name).toBe("shell");
      expect(p.toolCall.risk).toBe("R3");
      return { outcome: "approved", grantScope: "once" };
    });

    const sessionRes = await client.sendRequest<AcpSessionNewResult>(ACP_METHODS.SESSION_NEW, {
      cwd: "/work",
    });
    const promptRes = await client.sendRequest<AcpSessionPromptResult>(ACP_METHODS.SESSION_PROMPT, {
      sessionId: sessionRes.sessionId,
      prompt: "clean dist",
    });

    expect(clientAskedForPermission).toBe(true);
    expect(promptRes.stopReason).toBe("end_turn");

    server.close();
    client.close();
  });

  it("handles mid-turn cancel via session/cancel notification", async () => {
    const mockRunner: AcpTurnRunner = async (_prompt, ctx) => {
      return new Promise<AcpSessionPromptResult>((_, reject) => {
        ctx.signal.addEventListener("abort", () => {
          reject(new Error("ABORTED"));
        });
      });
    };

    const { server, client } = setupTestClientServer(mockRunner);

    const sessionRes = await client.sendRequest<AcpSessionNewResult>(ACP_METHODS.SESSION_NEW, {
      cwd: "/work",
    });

    // Start prompt without awaiting immediately
    const promptPromise = client.sendRequest<AcpSessionPromptResult>(ACP_METHODS.SESSION_PROMPT, {
      sessionId: sessionRes.sessionId,
      prompt: "long running task",
    });

    // Send cancel notification
    client.sendNotification(ACP_METHODS.SESSION_CANCEL, { sessionId: sessionRes.sessionId });

    const result = await promptPromise;
    expect(result.stopReason).toBe("cancelled");

    server.close();
    client.close();
  });

  it("replays session events on session/load", async () => {
    const replayedUpdates: AcpUpdateNotification[] = [];

    const mockRunner: AcpTurnRunner = async (_prompt, ctx) => {
      ctx.emitUpdate({
        updateType: "agent_message_delta",
        delta: { text: "Stored delta" },
      });
      return { stopReason: "end_turn" };
    };

    const { server, client } = setupTestClientServer(mockRunner);

    const sessionRes = await client.sendRequest<AcpSessionNewResult>(ACP_METHODS.SESSION_NEW, {
      cwd: "/work",
    });
    await client.sendRequest<AcpSessionPromptResult>(ACP_METHODS.SESSION_PROMPT, {
      sessionId: sessionRes.sessionId,
      prompt: "first prompt",
    });

    // Now attach listener and call session/load
    client.onNotification(ACP_METHODS.SESSION_UPDATE, (params) => {
      replayedUpdates.push(params as AcpUpdateNotification);
    });

    const loadRes = await client.sendRequest<AcpSessionLoadResult>(ACP_METHODS.SESSION_LOAD, {
      sessionId: sessionRes.sessionId,
    });

    expect(loadRes.replayed).toBe(1);
    expect(replayedUpdates.length).toBe(1);
    expect(replayedUpdates[0]?.delta?.text).toBe("Stored delta");

    server.close();
    client.close();
  });

  it("returns JSON-RPC error on invalid method or bad JSON", async () => {
    const { server, client, clientToServer, serverToClient } = setupTestClientServer();

    // 1. Method not found
    await expect(client.sendRequest("unknown_method", {})).rejects.toThrow(
      `JSON-RPC Error ${JSON_RPC_ERRORS.METHOD_NOT_FOUND}`,
    );

    // 2. Raw malformed JSON line
    const parsePromise = new Promise<string>((resolve) => {
      serverToClient.once("data", (chunk) => resolve(chunk.toString("utf8")));
    });
    clientToServer.write("{ invalid json line\n");

    const rawError = await parsePromise;
    expect(rawError).toContain(String(JSON_RPC_ERRORS.PARSE_ERROR));

    server.close();
    client.close();
  });
});
