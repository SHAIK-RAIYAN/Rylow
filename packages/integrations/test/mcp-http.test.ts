import { createFakeMcpHttpServer } from "@rylow/testkit";
import { afterEach, describe, expect, it } from "vitest";
import { HttpMcpConnection } from "../src/mcp/http.js";
import { McpManager } from "../src/mcp/manager.js";

describe("M4-T10: MCP Streamable HTTP and dual-revision negotiation", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup) {
        await cleanup().catch(() => {});
      }
    }
  });

  describe("MCP 2026-07-28 stateless revision", () => {
    it("negotiates 2026-07-28 via server/discover and calls standard tools", async () => {
      const server = await createFakeMcpHttpServer({ revision: "2026-07-28" });
      cleanups.push(server.close);

      const conn = new HttpMcpConnection("test-2026", {
        type: "http",
        url: server.url,
      });
      cleanups.push(() => conn.stop());

      await conn.start();
      expect(conn.state).toBe("ready");
      expect(conn.revision).toBe("2026-07-28");

      const tools = await conn.listTools();
      expect(tools.map((t) => t.name)).toContain("echo_2026");

      const res = await conn.callTool("echo_2026", { text: "rylow-fast" });
      expect(res.isError).toBe(false);
      expect(res.resultType).toBe("complete");
      expect(res.content[0]).toEqual({
        type: "text",
        text: "Echo: rylow-fast",
      });
    });

    it("handles MRTR (input_required -> inputResponses -> complete) loop", async () => {
      const server = await createFakeMcpHttpServer({ revision: "2026-07-28" });
      cleanups.push(server.close);

      let promptReceived = "";
      const conn = new HttpMcpConnection(
        "test-mrtr",
        {
          type: "http",
          url: server.url,
        },
        {
          onInputRequired: (requests) => {
            const req = requests[0] as { prompt?: string };
            promptReceived = req?.prompt ?? "";
            return [{ id: "otp_prompt", value: "987654" }];
          },
        },
      );
      cleanups.push(() => conn.stop());

      const res = await conn.callTool("ask_code", {});
      expect(promptReceived).toBe("Enter one-time passcode");
      expect(res.resultType).toBe("complete");
      expect(res.content[0]?.type).toBe("text");
      expect((res.content[0] as { text: string }).text).toContain("Verified code:");
      expect((res.content[0] as { text: string }).text).toContain("987654");
    });

    it("auto-reissues broken stream for R0 read-only tool", async () => {
      const server = await createFakeMcpHttpServer({
        revision: "2026-07-28",
        breakOnToolCallOnce: "get_metric",
      });
      cleanups.push(server.close);

      const conn = new HttpMcpConnection("test-reissue", {
        type: "http",
        url: server.url,
      });
      cleanups.push(() => conn.stop());

      // get_metric starts with get_ -> R0, auto-reissued on stream break
      const res = await conn.callTool("get_metric", {});
      expect(res.resultType).toBe("complete");
      expect(res.content[0]).toEqual({
        type: "text",
        text: "Metric: 42",
      });
    });

    it("throws TOOL_INTERRUPTED when non-idempotent tool stream breaks", async () => {
      const server = await createFakeMcpHttpServer({
        revision: "2026-07-28",
        breakOnToolCallOnce: "modify_db",
      });
      cleanups.push(server.close);

      const conn = new HttpMcpConnection("test-interrupted", {
        type: "http",
        url: server.url,
      });
      cleanups.push(() => conn.stop());

      await expect(conn.callTool("modify_db", {})).rejects.toThrow(/TOOL_INTERRUPTED/);
    });
  });

  describe("MCP 2025-11-25 handshake fallback", () => {
    it("falls back to 2025-11-25 handshake when server/discover is rejected", async () => {
      const server = await createFakeMcpHttpServer({ revision: "2025-11-25" });
      cleanups.push(server.close);

      const conn = new HttpMcpConnection("test-2025", {
        type: "http",
        url: server.url,
      });
      cleanups.push(() => conn.stop());

      await conn.start();
      expect(conn.state).toBe("ready");
      expect(conn.revision).toBe("2025-11-25");

      const tools = await conn.listTools();
      expect(tools.map((t) => t.name)).toContain("echo_2025");
    });

    it("treats missing resultType from 2025-11-25 server as complete", async () => {
      const server = await createFakeMcpHttpServer({ revision: "2025-11-25" });
      cleanups.push(server.close);

      const conn = new HttpMcpConnection("test-2025-resultType", {
        type: "http",
        url: server.url,
      });
      cleanups.push(() => conn.stop());

      const res = await conn.callTool("echo_2025", { text: "backward-compat" });
      expect(res.resultType).toBe("complete");
      expect(res.content[0]).toEqual({
        type: "text",
        text: "Echo: backward-compat",
      });
    });

    it("throws TOOL_INTERRUPTED on stream break for non-idempotent tool in 2025 revision", async () => {
      const server = await createFakeMcpHttpServer({
        revision: "2025-11-25",
        breakOnToolCallOnce: "mutate_record",
      });
      cleanups.push(server.close);

      const conn = new HttpMcpConnection("test-2025-break", {
        type: "http",
        url: server.url,
      });
      cleanups.push(() => conn.stop());

      await expect(conn.callTool("mutate_record", {})).rejects.toThrow(/TOOL_INTERRUPTED/);
    });
  });

  describe("McpManager HTTP integration & Auth", () => {
    it("bridges HTTP server tools and executes through McpManager with untrusted wrapper", async () => {
      const server = await createFakeMcpHttpServer({ revision: "2026-07-28" });
      cleanups.push(server.close);

      const manager = new McpManager();
      cleanups.push(() => manager.stopAll());

      manager.addServer("remote-api", {
        type: "http",
        url: server.url,
      });

      const tools = await manager.listAllTools();
      expect(tools.map((t) => t.contract.name)).toContain("mcp__remote-api__echo_2026");

      const execResult = await manager.executeTool("mcp__remote-api__echo_2026", {
        text: "through-manager",
      });
      expect(execResult.ok).toBe(true);
      if (execResult.ok) {
        expect(execResult.data.content).toContain("Echo: through-manager");
        expect(execResult.data.content).toContain('<untrusted source="mcp:remote-api/echo_2026">');
      }
    });

    it("passes bearer token from environment variable", async () => {
      process.env.TEST_MCP_TOKEN = "secret-token-123";
      const server = await createFakeMcpHttpServer({
        revision: "2026-07-28",
        token: "secret-token-123",
      });
      cleanups.push(server.close);

      const conn = new HttpMcpConnection("auth-server", {
        type: "http",
        url: server.url,
        auth: {
          type: "bearer",
          tokenEnv: "TEST_MCP_TOKEN",
        },
      });
      cleanups.push(() => conn.stop());

      await conn.start();
      expect(conn.state).toBe("ready");

      const tools = await conn.listTools();
      expect(tools.length).toBeGreaterThan(0);
      delete process.env.TEST_MCP_TOKEN;
    });

    it("fails with unauthorized when bearer token is missing or invalid", async () => {
      const server = await createFakeMcpHttpServer({
        revision: "2026-07-28",
        token: "expected-secret",
      });
      cleanups.push(server.close);

      const conn = new HttpMcpConnection("unauth-server", {
        type: "http",
        url: server.url,
      });
      cleanups.push(() => conn.stop());

      await expect(conn.start()).rejects.toThrow();
      expect(conn.state).toBe("error");
    });
  });
});
