import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JsonRpcConnection } from "../src/acp/index.js";
import { LspClient } from "../src/lsp/client.js";
import { LspFramer } from "../src/lsp/framing.js";
import { performOAuthFlow } from "../src/mcp/oauth.js";
import { FileMcpToolPinStore } from "../src/mcp/pins.js";
import { connectWithTimeout } from "../src/mcp/resilience.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("UX4-INT: cleanup and bounds", () => {
  it("jsonrpc: an aborted request frees its timer and rejects at once", async () => {
    vi.useFakeTimers();
    const conn = new JsonRpcConnection(new PassThrough(), new PassThrough());
    const ctl = new AbortController();
    const p = conn.sendRequest("x", {}, 24 * 60 * 60 * 1000, ctl.signal);
    const assertion = expect(p).rejects.toThrow(/OPERATION_ABORTED/);
    expect(vi.getTimerCount()).toBe(1);
    ctl.abort();
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
    conn.close();
  });

  it("lsp framing: an oversized Content-Length closes the stream instead of buffering", () => {
    const input = new PassThrough();
    const onClose = vi.fn();
    new LspFramer(input, new PassThrough(), () => {}, onClose);
    input.write(Buffer.from(`Content-Length: ${2 ** 31}\r\n\r\n`));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("lsp client: didClose forgets the file so it opens again later", () => {
    const toServer = new PassThrough();
    const sent: string[] = [];
    toServer.on("data", (d: Buffer) => sent.push(d.toString()));
    const client = new LspClient(new PassThrough(), toServer, { workspaceRoot: process.cwd() });
    const file = path.join(process.cwd(), "a.ts");
    expect(client.syncDocument(file, "x")).toBe(true);
    expect(client.syncDocument(file, "x")).toBe(false);
    client.didClose(file);
    expect(client.syncDocument(file, "x")).toBe(true);
  });

  it("pins: concurrent saves do not clash and leave no temp file", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-pins-"));
    try {
      const store = new FileMcpToolPinStore(path.join(dir, "pins.json"));
      await Promise.all([store.save({ a: "1" }), store.save({ b: "2" }), store.save({ c: "3" })]);
      expect(Object.keys(await store.load())).toHaveLength(1);
      expect(await fs.readdir(dir)).toEqual(["pins.json"]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("connectWithTimeout clears its timer on success and rejects on the deadline", async () => {
    vi.useFakeTimers();
    await connectWithTimeout(Promise.resolve(), 1000, "late");
    expect(vi.getTimerCount()).toBe(0);
    const slow = connectWithTimeout(new Promise(() => {}), 1000, "late");
    const assertion = expect(slow).rejects.toThrow("late");
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("oauth: the loopback port is released when onAuthorizeUrl throws", async () => {
    let port = 0;
    await expect(
      performOAuthFlow({
        serverUrl: "http://as.example",
        asMetadata: {
          issuer: "http://as.example",
          authorizationEndpoint: "http://as.example/authorize",
          tokenEndpoint: "http://as.example/token",
        },
        canonicalResource: "http://as.example/mcp",
        storage: {
          getTokens: async () => undefined,
          setTokens: async () => {},
          deleteTokens: async () => {},
        } as never,
        onAuthorizeUrl: (url) => {
          port = Number(new URL(new URL(url).searchParams.get("redirect_uri") ?? "").port);
          throw new Error("no browser");
        },
      }),
    ).rejects.toThrow("no browser");
    expect(port).toBeGreaterThan(0);
    // Nothing listens there any more.
    await expect(
      new Promise<void>((resolve, reject) => {
        const s = net.connect(port, "127.0.0.1", () => {
          s.destroy();
          resolve();
        });
        s.on("error", reject);
      }),
    ).rejects.toThrow();
  });
});
