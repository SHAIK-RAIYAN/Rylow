import * as path from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { LspClient, pathKey } from "../src/lsp/client.js";
import { LspFramer, type LspMessage } from "../src/lsp/framing.js";

function pair() {
  const toServer = new PassThrough();
  const toClient = new PassThrough();
  const received: LspMessage[] = [];
  const server = new LspFramer(toServer, toClient, (m) => {
    received.push(m);
    if (m.method === "initialize") {
      server.write({ jsonrpc: "2.0", id: m.id, result: { capabilities: {} } });
    }
    if (m.method === "shutdown") {
      server.write({ jsonrpc: "2.0", id: m.id, result: null });
    }
  });
  const client = new LspClient(toClient, toServer, { workspaceRoot: process.cwd(), name: "fake" });
  return { client, server, received, toServer, toClient };
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe("B7: LSP framing", () => {
  it("handles a big message split into many chunks", async () => {
    const input = new PassThrough();
    const got: LspMessage[] = [];
    new LspFramer(input, new PassThrough(), (m) => got.push(m));
    const body = JSON.stringify({
      jsonrpc: "2.0",
      method: "x",
      params: { text: "é".repeat(50_000) },
    });
    const buf = Buffer.concat([
      Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n`),
      Buffer.from(body),
      Buffer.from(`Content-Length: 2\r\n\r\n{}`),
    ]);
    for (let i = 0; i < buf.length; i += 7) input.write(buf.subarray(i, i + 7));
    await tick();
    expect(got).toHaveLength(2);
    expect(((got[0]?.params ?? { text: "" }) as { text: string }).text.length).toBe(50_000);
  });
});

describe("B7: LSP client", () => {
  it("sends shutdown and exit before it stops", async () => {
    const { client, received } = pair();
    await client.initialize();
    await client.shutdown();
    await tick();
    expect(received.map((m) => m.method)).toContain("shutdown");
    expect(received.map((m) => m.method)).toContain("exit");
    expect(received.find((m) => m.method === "initialize")?.params).toMatchObject({
      processId: process.pid,
    });
  });

  it("fails waiting requests at once when the server goes away, and tells its owner", async () => {
    const { client, toClient } = pair();
    await client.initialize();
    let dead = 0;
    client.onDead = () => dead++;
    const p = client.sendRequest("textDocument/hover", {});
    p.catch(() => {});
    toClient.destroy();
    await expect(p).rejects.toThrow(/exited/);
    expect(dead).toBe(1);
    await expect(client.sendRequest("x")).rejects.toThrow(/exited/);
    expect(client.dead).toBe(true);
  });

  it("does not crash when the server input is gone (EPIPE)", async () => {
    const { client, toServer } = pair();
    await client.initialize();
    toServer.destroy(new Error("EPIPE"));
    await tick();
    expect(() => client.sendNotification("x")).not.toThrow();
  });

  it("cancels a request when the signal aborts", async () => {
    const { client, received } = pair();
    await client.initialize();
    const ac = new AbortController();
    const p = client.sendRequest("workspace/symbol", { query: "a" }, { signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toThrow(/OPERATION_ABORTED/);
    await tick();
    expect(received.some((m) => m.method === "$/cancelRequest")).toBe(true);
  });

  it("answers requests from the server", async () => {
    const { client, server, received } = pair();
    await client.initialize();
    server.write({
      jsonrpc: "2.0",
      id: 77,
      method: "workspace/configuration",
      params: { items: [{}, {}] },
    });
    server.write({ jsonrpc: "2.0", id: 78, method: "weird/unknown" });
    await tick(50);
    expect(received.find((m) => m.id === 77)?.result).toEqual([null, null]);
    expect(received.find((m) => m.id === 78)?.error?.code).toBe(-32601);
  });

  it("keeps errors for an unchanged file and returns clean results at once", async () => {
    const { client, server } = pair();
    await client.initialize();
    const file = path.resolve("fake-dir with space", "a b.ts");
    const uri = pathToFileURL(file).toString();

    expect(client.syncDocument(file, "let x: string = 1;")).toBe(true);
    server.write({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: {
        uri,
        diagnostics: [
          {
            range: { start: { line: 0, character: 4 }, end: { line: 0, character: 5 } },
            message: "bad",
            severity: 1,
          },
        ],
      },
    });
    await tick();
    // Same text again: nothing is sent and the stored errors stay.
    expect(client.syncDocument(file, "let x: string = 1;")).toBe(false);
    const again = await client.waitForDiagnostics(file, 5000);
    expect(again).toHaveLength(1);

    // A change drops the old answer; an empty publish then returns immediately.
    expect(client.syncDocument(file, "let x = 1;")).toBe(true);
    expect(client.getDiagnostics(file)).toHaveLength(0);
    const waiting = client.waitForDiagnostics(file, 5000);
    server.write({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: { uri, diagnostics: [] },
    });
    const start = Date.now();
    expect(await waiting).toEqual([]);
    expect(Date.now() - start).toBeLessThan(1000);
    // Now the clean answer is stored: no wait at all.
    const t0 = Date.now();
    await client.waitForDiagnostics(file, 5000);
    expect(Date.now() - t0).toBeLessThan(200);
  });

  it("stops waiting for diagnostics when aborted", async () => {
    const { client } = pair();
    await client.initialize();
    const ac = new AbortController();
    const p = client.waitForDiagnostics(path.resolve("zz.ts"), 5000, ac.signal);
    setTimeout(() => ac.abort(), 20);
    const start = Date.now();
    expect(await p).toEqual([]);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it.runIf(process.platform === "win32")("treats Windows paths case-insensitively", () => {
    expect(pathKey("C:\\Work\\A.ts")).toBe(pathKey("c:\\work\\a.ts"));
  });
});
