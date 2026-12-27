import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  ACP_METHODS,
  AcpAgentServer,
  type AcpInitializeResult,
  type AcpSessionNewResult,
  type AcpSessionPromptResult,
  type AcpTurnRunner,
  type AcpWireRequestPermissionParams,
  type AcpWireUpdateNotification,
  JSON_RPC_ERRORS,
  JsonRpcConnection,
} from "../src/acp/index.js";

describe("ACP (Agent Client Protocol) v1 wire format", () => {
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

  const newSession = (client: JsonRpcConnection) =>
    client.sendRequest<AcpSessionNewResult>(ACP_METHODS.SESSION_NEW, {
      cwd: "/work",
      mcpServers: [],
    });

  it("initialize advertises only what is implemented", async () => {
    const { server, client } = setupTestClientServer();

    const res = await client.sendRequest<AcpInitializeResult>(ACP_METHODS.INITIALIZE, {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
      clientInfo: { name: "zed", version: "0.140.0" },
    });

    expect(res.protocolVersion).toBe(1);
    expect(res.agentInfo.name).toBe("rylow-test");
    expect(res.agentCapabilities.loadSession).toBe(false);
    expect(res.agentCapabilities.promptCapabilities).toEqual({
      image: false,
      audio: false,
      embeddedContext: true,
    });
    expect(res.agentCapabilities.mcpCapabilities).toEqual({ http: false, sse: false });
    expect(res.authMethods.length).toBeGreaterThan(0);

    server.close();
    client.close();
  });

  it("authenticate points to the CLI instead of taking keys", async () => {
    const { server, client } = setupTestClientServer();
    await expect(client.sendRequest(ACP_METHODS.AUTHENTICATE, { methodId: "cli" })).rejects.toThrow(
      /rylow auth login/,
    );
    server.close();
    client.close();
  });

  it("session/new returns the modes; set_mode takes modeId and rejects yolo", async () => {
    const { server, client } = setupTestClientServer();
    const updates: AcpWireUpdateNotification[] = [];
    client.onNotification(ACP_METHODS.SESSION_UPDATE, (p) => {
      updates.push(p as AcpWireUpdateNotification);
    });

    const created = await newSession(client);
    expect(created.sessionId).toBeDefined();
    expect(created.modes.availableModes.map((m) => m.id)).toEqual([
      "plan",
      "ask",
      "auto-edit",
      "auto",
    ]);
    expect(created.modes.currentModeId).toBe("auto-edit");

    await client.sendRequest(ACP_METHODS.SESSION_SET_MODE, {
      sessionId: created.sessionId,
      modeId: "ask",
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(updates[0]?.update).toEqual({
      sessionUpdate: "current_mode_update",
      currentModeId: "ask",
    });

    await expect(
      client.sendRequest(ACP_METHODS.SESSION_SET_MODE, {
        sessionId: created.sessionId,
        modeId: "yolo",
      }),
    ).rejects.toThrow();

    server.close();
    client.close();
  });

  it("streams message chunks and tool calls as session/update with sessionUpdate kinds", async () => {
    const updates: AcpWireUpdateNotification[] = [];
    const mockRunner: AcpTurnRunner = async (prompt, ctx) => {
      ctx.emitUpdate({
        updateType: "agent_message_delta",
        delta: { text: `Thinking about: ${prompt}` },
      });
      ctx.emitUpdate({
        updateType: "tool_call_started",
        toolCall: { id: "tc_1", name: "read_file", input: { path: "main.ts" } },
      });
      ctx.emitUpdate({
        updateType: "tool_call_completed",
        toolCall: { id: "tc_1", name: "read_file", output: "console.log(42);" },
      });
      return { stopReason: "end_turn" };
    };
    const { server, client } = setupTestClientServer(mockRunner);
    client.onNotification(ACP_METHODS.SESSION_UPDATE, (p) => {
      updates.push(p as AcpWireUpdateNotification);
    });

    const s = await newSession(client);
    const res = await client.sendRequest<AcpSessionPromptResult>(ACP_METHODS.SESSION_PROMPT, {
      sessionId: s.sessionId,
      prompt: [{ type: "text", text: "inspect main.ts" }],
    });
    await new Promise((r) => setTimeout(r, 20));

    expect(res.stopReason).toBe("end_turn");
    expect(updates.map((u) => u.update.sessionUpdate)).toEqual([
      "agent_message_chunk",
      "tool_call",
      "tool_call_update",
    ]);
    expect(updates[0]?.update).toEqual({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Thinking about: inspect main.ts" },
    });
    expect(updates[1]?.update).toMatchObject({
      toolCallId: "tc_1",
      title: "read_file",
      kind: "read",
      status: "in_progress",
      rawInput: { path: "main.ts" },
    });
    expect(updates[2]?.update).toMatchObject({
      toolCallId: "tc_1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "console.log(42);" } }],
    });

    server.close();
    client.close();
  });

  it("turns embedded resources and links into prompt text", async () => {
    let seen = "";
    const { server, client } = setupTestClientServer(async (prompt) => {
      seen = prompt;
      return { stopReason: "end_turn" };
    });
    const s = await newSession(client);
    await client.sendRequest(ACP_METHODS.SESSION_PROMPT, {
      sessionId: s.sessionId,
      prompt: [
        { type: "text", text: "fix this" },
        { type: "resource", resource: { uri: "file:///a.ts", text: "let a = 1;" } },
        { type: "resource_link", uri: "file:///b.ts", name: "b.ts" },
      ],
    });
    expect(seen).toContain("fix this");
    expect(seen).toContain("let a = 1;");
    expect(seen).toContain("file:///b.ts");
    server.close();
    client.close();
  });

  it("asks the client with session/request_permission options and maps the answer", async () => {
    let asked: AcpWireRequestPermissionParams | undefined;
    const answers: string[] = [];
    const { server, client } = setupTestClientServer(async (_p, ctx) => {
      const r = await ctx.requestPermission({
        toolCall: { id: "tc_rm", name: "shell", input: { command: "rm -rf dist" }, risk: "R3" },
        options: ["approve_once", "approve_session", "reject"],
      });
      answers.push(`${r.outcome}:${r.grantScope ?? ""}`);
      return { stopReason: "end_turn" };
    });
    let optionToPick = "allow_always";
    client.onRequest(ACP_METHODS.REQUEST_PERMISSION, async (params: unknown) => {
      asked = params as AcpWireRequestPermissionParams;
      return { outcome: { outcome: "selected", optionId: optionToPick } };
    });

    const s = await newSession(client);
    await client.sendRequest(ACP_METHODS.SESSION_PROMPT, { sessionId: s.sessionId, prompt: "go" });
    expect(asked?.toolCall).toMatchObject({ toolCallId: "tc_rm", title: "shell", kind: "execute" });
    expect(asked?.options.map((o) => [o.optionId, o.kind])).toEqual([
      ["allow_once", "allow_once"],
      ["allow_always", "allow_always"],
      ["reject_once", "reject_once"],
    ]);
    optionToPick = "reject_once";
    await client.sendRequest(ACP_METHODS.SESSION_PROMPT, { sessionId: s.sessionId, prompt: "go" });
    expect(answers).toEqual(["approved:session", "rejected:"]);

    server.close();
    client.close();
  });

  it("a cancelled permission answer means rejected", async () => {
    const answers: string[] = [];
    const { server, client } = setupTestClientServer(async (_p, ctx) => {
      answers.push(
        (
          await ctx.requestPermission({
            toolCall: { id: "t", name: "shell", input: {} },
            options: ["approve_once", "reject"],
          })
        ).outcome,
      );
      return { stopReason: "end_turn" };
    });
    client.onRequest(ACP_METHODS.REQUEST_PERMISSION, async () => ({
      outcome: { outcome: "cancelled" },
    }));
    const s = await newSession(client);
    await client.sendRequest(ACP_METHODS.SESSION_PROMPT, { sessionId: s.sessionId, prompt: "go" });
    expect(answers).toEqual(["rejected"]);
    server.close();
    client.close();
  });

  it("handles mid-turn cancel via session/cancel notification", async () => {
    const { server, client } = setupTestClientServer(
      (_prompt, ctx) =>
        new Promise<AcpSessionPromptResult>((_, reject) => {
          ctx.signal.addEventListener("abort", () => reject(new Error("ABORTED")));
        }),
    );
    const s = await newSession(client);
    const p = client.sendRequest<AcpSessionPromptResult>(ACP_METHODS.SESSION_PROMPT, {
      sessionId: s.sessionId,
      prompt: [{ type: "text", text: "long running task" }],
    });
    client.sendNotification(ACP_METHODS.SESSION_CANCEL, { sessionId: s.sessionId });
    expect((await p).stopReason).toBe("cancelled");
    server.close();
    client.close();
  });

  it("keeps a coalesced history and replays it on session/load for a live session", async () => {
    const replayed: AcpWireUpdateNotification[] = [];
    const { server, client } = setupTestClientServer(async (_p, ctx) => {
      ctx.emitUpdate({ updateType: "agent_message_delta", delta: { text: "Stored " } });
      ctx.emitUpdate({ updateType: "agent_message_delta", delta: { text: "delta" } });
      return { stopReason: "end_turn" };
    });
    const s = await newSession(client);
    await client.sendRequest(ACP_METHODS.SESSION_PROMPT, {
      sessionId: s.sessionId,
      prompt: "first",
    });
    await new Promise((r) => setTimeout(r, 20));

    client.onNotification(ACP_METHODS.SESSION_UPDATE, (p) => {
      replayed.push(p as AcpWireUpdateNotification);
    });
    await client.sendRequest(ACP_METHODS.SESSION_LOAD, {
      sessionId: s.sessionId,
      cwd: "/work",
      mcpServers: [],
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(replayed).toHaveLength(1);
    expect(replayed[0]?.update).toEqual({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Stored delta" },
    });

    server.close();
    client.close();
  });

  it("returns JSON-RPC error on invalid method or bad JSON", async () => {
    const { server, client, clientToServer, serverToClient } = setupTestClientServer();

    await expect(client.sendRequest("unknown_method", {})).rejects.toThrow(
      `JSON-RPC Error ${JSON_RPC_ERRORS.METHOD_NOT_FOUND}`,
    );

    const parsePromise = new Promise<string>((resolve) => {
      serverToClient.once("data", (chunk) => resolve(chunk.toString("utf8")));
    });
    clientToServer.write("{ invalid json line\n");
    expect(await parsePromise).toContain(String(JSON_RPC_ERRORS.PARSE_ERROR));

    server.close();
    client.close();
  });
});
