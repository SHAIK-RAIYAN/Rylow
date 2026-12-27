import * as http from "node:http";
import { createFakeOAuthServer } from "@rylow/testkit";
import { describe, expect, it } from "vitest";
import { HttpMcpConnection } from "../src/mcp/http.js";
import { InMemoryMcpOAuthStorage } from "../src/mcp/oauth.js";

describe("B7: OAuth token refused with HTTP 401", () => {
  it("refreshes the token and repeats the request once", async () => {
    const as = await createFakeOAuthServer({ enforceResource: false });
    let url = "";
    let unauthorized = 0;
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => {
        raw += c;
      });
      req.on("end", () => {
        if (req.url?.startsWith("/.well-known/oauth-protected-resource")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ resource: url, authorization_servers: [as.url] }));
          return;
        }
        const token = (req.headers.authorization ?? "").replace("Bearer ", "");
        const valid = as.getIssuedTokens().some((t) => t.accessToken === token);
        if (!valid) {
          unauthorized++;
          res.writeHead(401).end();
          return;
        }
        const body = JSON.parse(raw) as { id: number; method: string };
        res.writeHead(200, { "Content-Type": "application/json" });
        const result =
          body.method === "tools/call"
            ? { content: [{ type: "text", text: "hi" }] }
            : { protocolVersion: "2026-07-28", capabilities: {} };
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;

    const storage = new InMemoryMcpOAuthStorage();
    const conn = new HttpMcpConnection(
      "o",
      { type: "http", url, auth: { type: "oauth" } },
      { oauthStorage: storage },
    );
    try {
      // Seed a token the server does not know, but with a refresh token the AS accepts.
      const prm = { issuer: as.issuer };
      await storage.setTokens(prm.issuer, url, {
        accessToken: "stale",
        refreshToken: "rt_good",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      });
      const res = await conn.callTool("anything", {});
      expect((res.content[0] as { text: string }).text).toBe("hi");
      expect(unauthorized).toBeGreaterThan(0);
      const saved = await storage.getTokens(prm.issuer, url);
      expect(saved?.accessToken).toMatch(/^at_refreshed_/);
    } finally {
      await conn.stop();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await as.close();
    }
  }, 30000);
});
