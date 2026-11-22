import { describe, expect, it } from "vitest";
import {
  formatMcpToolName,
  isToolAllowed,
  parseMcpToolName,
  sanitizeServerName,
  sanitizeToolName,
  wrapMcpOutput,
} from "../src/mcp/bridge.js";
import { buildMcpStdioEnv } from "../src/mcp/env.js";

describe("MCP Bridge & Utilities (M4-T09)", () => {
  describe("Naming sanitization & parsing", () => {
    it("sanitizes server names to lowercase alphanumeric and single hyphens, capped at 32 chars", () => {
      expect(sanitizeServerName("My_Postgres_Server!!")).toBe("my-postgres-server");
      expect(sanitizeServerName("---a--b---")).toBe("a--b");
      expect(sanitizeServerName("a".repeat(40)).length).toBe(32);
    });

    it("sanitizes tool names to [a-zA-Z0-9_-]", () => {
      expect(sanitizeToolName("my tool:action?")).toBe("my_tool_action_");
      expect(sanitizeToolName("get-user_data")).toBe("get-user_data");
    });

    it("formats bridged name mcp__<server>__<tool> capped to 64 chars", () => {
      expect(formatMcpToolName("github", "create_pr")).toBe("mcp__github__create_pr");
      const longTool = "t".repeat(80);
      const bridged = formatMcpToolName("server", longTool);
      expect(bridged.length).toBeLessThanOrEqual(64);
      expect(bridged.startsWith("mcp__server__")).toBe(true);
    });

    it("parses valid bridged tool names and rejects invalid names", () => {
      expect(parseMcpToolName("mcp__github__create_pr")).toEqual({
        server: "github",
        tool: "create_pr",
      });
      expect(parseMcpToolName("not_mcp_tool")).toBeUndefined();
      expect(parseMcpToolName("mcp__alone")).toBeUndefined();
    });
  });

  describe("Tool allow/deny filters", () => {
    it("filters tools using glob patterns", () => {
      const filter = {
        allow: ["get_*", "list_*"],
        deny: ["get_secret*"],
      };

      expect(isToolAllowed("get_user", filter)).toBe(true);
      expect(isToolAllowed("list_items", filter)).toBe(true);
      expect(isToolAllowed("delete_user", filter)).toBe(false);
      expect(isToolAllowed("get_secret_token", filter)).toBe(false);
    });

    it("allows all tools when no filter is provided", () => {
      expect(isToolAllowed("anything")).toBe(true);
    });
  });

  describe("wrapMcpOutput", () => {
    it("caps output size and redacts secrets within untrusted tags", () => {
      const text = "Found secret: sk-ant-abcdef1234567890abcdef";
      const wrapped = wrapMcpOutput("my-server", "fetch_data", text, 100);
      expect(wrapped).toContain('<untrusted source="mcp:my-server/fetch_data">');
      expect(wrapped).toContain("[REDACTED:ANTHROPIC_KEY]");
      expect(wrapped).toContain("</untrusted>");
    });
  });

  describe("buildMcpStdioEnv", () => {
    it("filters out un-declared secrets from host environment", () => {
      const host = {
        PATH: "/usr/bin",
        OPENAI_API_KEY: "sk-should-be-stripped",
        ANTHROPIC_API_KEY: "sk-ant-should-be-stripped",
        CUSTOM_SECRET: "strip-me",
        HOME: "/home/user",
      };

      const declared = {
        ALLOWED_CUSTOM: "allowed_value",
      };

      const env = buildMcpStdioEnv(declared, host);
      expect(env.PATH).toBe("/usr/bin");
      expect(env.HOME).toBe("/home/user");
      expect(env.ALLOWED_CUSTOM).toBe("allowed_value");
      expect(env.OPENAI_API_KEY).toBeUndefined();
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.CUSTOM_SECRET).toBeUndefined();
    });
  });
});
