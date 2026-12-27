import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { ACP_METHODS, AcpAgentServer, JsonRpcConnection } from "../src/acp/index.js";

function setup(turnRunner?: ConstructorParameters<typeof AcpAgentServer>[2]) {
  const toServer = new PassThrough();
  const toClient = new PassThrough();
  const server = new AcpAgentServer(toServer, toClient, turnRunner);
  const client = new JsonRpcConnection(toClient, toServer);
  return { server, client, toServer, toClient };
}

describe("B7: ACP hardening", () => {
  it("fails loudly when no agent is attached (no echo stand-in)", async () => {
    const { server, client } = setup();
    const s = await client.sendRequest<{ sessionId: string }>(ACP_METHODS.SESSION_NEW, {
      cwd: "/w",
    });
    await expect(
      client.sendRequest(ACP_METHODS.SESSION_PROMPT, { sessionId: s.sessionId, prompt: "hi" }),
    ).rejects.toThrow(/AGENT_NOT_CONNECTED/);
    server.close();
    client.close();
  });

  it("rejects a second prompt while a turn runs, and cancel still works", async () => {
    let started!: () => void;
    const running = new Promise<void>((r) => {
      started = r;
    });
    const { server, client } = setup({
      turnRunner: async (_p, ctx) => {
        started();
        await new Promise<void>((r) => ctx.signal.addEventListener("abort", () => r()));
        return { stopReason: "cancelled" };
      },
    });
    const s = await client.sendRequest<{ sessionId: string }>(ACP_METHODS.SESSION_NEW, {
      cwd: "/w",
    });
    const first = client.sendRequest<{ stopReason: string }>(ACP_METHODS.SESSION_PROMPT, {
      sessionId: s.sessionId,
      prompt: "a",
    });
    await running;
    await expect(
      client.sendRequest(ACP_METHODS.SESSION_PROMPT, { sessionId: s.sessionId, prompt: "b" }),
    ).rejects.toThrow(/SESSION_BUSY/);
    client.sendNotification(ACP_METHODS.SESSION_CANCEL, { sessionId: s.sessionId });
    expect((await first).stopReason).toBe("cancelled");
    server.close();
    client.close();
  });

  it("close() aborts a running turn", async () => {
    let aborted = false;
    let started!: () => void;
    const running = new Promise<void>((r) => {
      started = r;
    });
    const { server, client } = setup({
      turnRunner: async (_p, ctx) => {
        started();
        await new Promise<void>((r) =>
          ctx.signal.addEventListener("abort", () => {
            aborted = true;
            r();
          }),
        );
        return { stopReason: "cancelled" };
      },
    });
    const s = await client.sendRequest<{ sessionId: string }>(ACP_METHODS.SESSION_NEW, {
      cwd: "/w",
    });
    client
      .sendRequest(ACP_METHODS.SESSION_PROMPT, { sessionId: s.sessionId, prompt: "a" })
      .catch(() => {});
    await running;
    server.close();
    expect(aborted).toBe(true);
    client.close();
  });

  it("a permission request ends when the turn is cancelled", async () => {
    let permission: Promise<unknown> | undefined;
    let started!: () => void;
    const running = new Promise<void>((r) => {
      started = r;
    });
    const { server, client } = setup({
      turnRunner: async (_p, ctx) => {
        permission = ctx.requestPermission({
          toolCall: { id: "t", name: "write_file", input: {} },
          options: ["approve_once", "reject"],
        });
        permission.catch(() => {});
        started();
        await permission.catch(() => {});
        return { stopReason: "cancelled" };
      },
    });
    client.onRequest(ACP_METHODS.REQUEST_PERMISSION, () => new Promise(() => {}));
    const s = await client.sendRequest<{ sessionId: string }>(ACP_METHODS.SESSION_NEW, {
      cwd: "/w",
    });
    const turn = client.sendRequest<{ stopReason: string }>(ACP_METHODS.SESSION_PROMPT, {
      sessionId: s.sessionId,
      prompt: "a",
    });
    await running;
    client.sendNotification(ACP_METHODS.SESSION_CANCEL, { sessionId: s.sessionId });
    expect((await turn).stopReason).toBe("cancelled");
    await expect(permission).rejects.toThrow(/OPERATION_ABORTED/);
    server.close();
    client.close();
  });

  it("keeps a multi-byte character that is split between chunks, and answers parse errors with id null", async () => {
    const { server, toServer, toClient } = setup();
    const lines: string[] = [];
    toClient.on("data", (d: Buffer) => lines.push(d.toString("utf8")));
    const msg = Buffer.from(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "é\u00e9" } } })}\n`,
    );
    const cut = msg.indexOf(0xc3) + 1; // inside the first two-byte character
    toServer.write(msg.subarray(0, cut));
    toServer.write(msg.subarray(cut));
    toServer.write("not json\n");
    await new Promise((r) => setTimeout(r, 50));
    const out = lines
      .join("")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(out.find((m) => m.id === 1)?.result?.protocolVersion).toBe(1);
    expect(out.find((m) => m.error?.code === -32700)?.id).toBeNull();
    server.close();
  });
});
