import type { ToolContract, ToolExecutionResult } from "@rylow/protocol";
import {
  createBridgedMcpToolContract,
  executeBridgedMcpTool,
  isToolAllowed,
  type McpBridgeOutput,
  parseMcpToolName,
} from "./bridge.js";
import { HttpMcpConnection } from "./http.js";
import type { McpOAuthStorage } from "./oauth.js";
import { StdioMcpConnection } from "./stdio.js";
import type {
  McpConnection,
  McpConnectionState,
  McpServerConfig,
  McpServerType,
  McpToolDef,
} from "./types.js";

export interface McpManagerOptions {
  servers?: Record<string, McpServerConfig> | undefined;
  maxOutputBytes?: number | undefined;
  onInputRequired?: (
    server: string,
    requests: unknown[],
  ) => Promise<unknown[] | Record<string, unknown>> | unknown[] | Record<string, unknown>;
  oauthStorage?: McpOAuthStorage | undefined;
  onAuthorizeUrl?: ((server: string, url: string) => void) | undefined;
}

export class McpManager {
  private _connections = new Map<string, McpConnection>();
  private _configs = new Map<string, McpServerConfig>();
  private _cachedTools = new Map<
    string,
    {
      server: string;
      contract: ToolContract<Record<string, unknown>, McpBridgeOutput>;
      toolDef: McpToolDef;
    }
  >();
  private _options: McpManagerOptions;
  readonly maxOutputBytes: number;

  constructor(options: McpManagerOptions = {}) {
    this._options = options;
    this.maxOutputBytes = options.maxOutputBytes ?? 100000;
    if (options.servers) {
      for (const [name, config] of Object.entries(options.servers)) {
        this.addServer(name, config);
      }
    }
  }

  addServer(name: string, config: McpServerConfig): McpConnection {
    if (this._connections.has(name)) {
      throw new Error(`MCP server '${name}' is already registered`);
    }

    let conn: McpConnection;
    if (config.type === "stdio") {
      conn = new StdioMcpConnection(name, config);
    } else if (config.type === "http") {
      const inputHandler = this._options.onInputRequired;
      const authUrlHandler = this._options.onAuthorizeUrl;
      conn = new HttpMcpConnection(name, config, {
        ...(inputHandler ? { onInputRequired: (reqs) => inputHandler(name, reqs) } : {}),
        ...(this._options.oauthStorage ? { oauthStorage: this._options.oauthStorage } : {}),
        ...(authUrlHandler ? { onAuthorizeUrl: (url) => authUrlHandler(name, url) } : {}),
      });
    } else {
      throw new Error(
        `Unsupported MCP server transport type: ${(config as { type: string }).type}`,
      );
    }

    this._connections.set(name, conn);
    this._configs.set(name, config);
    return conn;
  }

  async removeServer(name: string): Promise<boolean> {
    const conn = this._connections.get(name);
    if (!conn) return false;

    await conn.stop().catch(() => {});
    this._connections.delete(name);
    this._configs.delete(name);

    // Clean up cached tools for this server
    for (const [key, val] of this._cachedTools.entries()) {
      if (val.server === name) {
        this._cachedTools.delete(key);
      }
    }

    return true;
  }

  getServer(name: string): McpConnection | undefined {
    return this._connections.get(name);
  }

  getServerConfig(name: string): McpServerConfig | undefined {
    return this._configs.get(name);
  }

  listServers(): Array<{
    name: string;
    state: McpConnectionState;
    type: McpServerType;
  }> {
    const list: Array<{
      name: string;
      state: McpConnectionState;
      type: McpServerType;
    }> = [];

    for (const [name, conn] of this._connections.entries()) {
      const config = this._configs.get(name);
      list.push({
        name,
        state: conn.state,
        type: config?.type ?? "stdio",
      });
    }

    return list;
  }

  /**
   * Discovers and bridges all allowed tools across registered servers.
   */
  async listAllTools(signal?: AbortSignal): Promise<
    Array<{
      server: string;
      contract: ToolContract<Record<string, unknown>, McpBridgeOutput>;
      toolDef: McpToolDef;
    }>
  > {
    const result: Array<{
      server: string;
      contract: ToolContract<Record<string, unknown>, McpBridgeOutput>;
      toolDef: McpToolDef;
    }> = [];

    for (const [name, conn] of this._connections.entries()) {
      const config = this._configs.get(name);

      try {
        const tools = await conn.listTools(signal);
        for (const tool of tools) {
          if (!isToolAllowed(tool.name, config?.tools)) {
            continue;
          }

          const contract = createBridgedMcpToolContract({
            serverName: name,
            toolDef: tool,
            connection: conn,
            config: config?.type === "stdio" ? config : undefined,
            maxOutputBytes: this.maxOutputBytes,
          });

          const entry = { server: name, contract, toolDef: tool };
          this._cachedTools.set(contract.name, entry);
          result.push(entry);
        }
      } catch (_err) {
        // Log/swallow per-server discovery error so other servers continue
      }
    }

    return result;
  }

  /**
   * Executes a bridged tool call 'mcp__<server>__<tool>'.
   */
  async executeTool(
    bridgedName: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ToolExecutionResult<McpBridgeOutput>> {
    const parsed = parseMcpToolName(bridgedName);
    if (!parsed) {
      return {
        ok: false,
        error: `Invalid MCP tool name: '${bridgedName}'`,
        code: "TOOL_NOT_FOUND",
      };
    }

    const { server, tool } = parsed;
    const conn = this._connections.get(server);
    if (!conn) {
      return {
        ok: false,
        error: `MCP server '${server}' is not registered`,
        code: "TOOL_NOT_FOUND",
      };
    }

    const config = this._configs.get(server);
    if (!isToolAllowed(tool, config?.tools)) {
      return {
        ok: false,
        error: `POLICY_DENIED: MCP tool '${tool}' from server '${server}' is denied by configuration`,
        code: "POLICY_DENIED",
      };
    }

    // Try finding cached tool def or call directly
    const cached = this._cachedTools.get(bridgedName);
    const toolDef: McpToolDef = cached?.toolDef ?? {
      name: tool,
      inputSchema: { type: "object" },
    };

    return executeBridgedMcpTool(
      {
        serverName: server,
        toolDef,
        connection: conn,
        config: config?.type === "stdio" ? config : undefined,
        maxOutputBytes: this.maxOutputBytes,
      },
      input,
      signal,
    );
  }

  async stopAll(): Promise<void> {
    for (const conn of this._connections.values()) {
      await conn.stop().catch(() => {});
    }
    this._cachedTools.clear();
  }
}
