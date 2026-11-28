import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { RYLOW_VERSION } from "@rylow/protocol";
import {
  discoverAuthorizationServerMetadata,
  discoverProtectedResourceMetadata,
  InMemoryMcpOAuthStorage,
  type McpAuthorizationServerMetadata,
  type McpOAuthStorage,
  performOAuthFlow,
  refreshOAuthTokens,
} from "./oauth.js";
import type {
  McpCallResult,
  McpConnection,
  McpConnectionState,
  McpHttpConfig,
  McpProtocolRevision,
  McpToolDef,
} from "./types.js";

export interface HttpMcpConnectionOptions {
  onInputRequired?:
    | ((
        requests: unknown[],
      ) => Promise<unknown[] | Record<string, unknown>> | unknown[] | Record<string, unknown>)
    | undefined;
  oauthStorage?: McpOAuthStorage | undefined;
  onAuthorizeUrl?: ((url: string) => void) | undefined;
}

/**
 * MCP client connection for Streamable HTTP servers.
 * Negotiates 2026-07-28 (stateless with MRTR) first, falling back to 2025-11-25 handshake.
 * Normative reference: MCP.md §1, §2, §4
 */
export class HttpMcpConnection implements McpConnection {
  readonly name: string;
  readonly config: McpHttpConfig;
  private _state: McpConnectionState = "disabled";
  private _revision?: McpProtocolRevision | undefined;
  private _client?: Client | undefined;
  private _transport?: StreamableHTTPClientTransport | undefined;
  private _nextRequestId = 1;
  private _options: HttpMcpConnectionOptions;
  private _oauthStorage: McpOAuthStorage;
  private _asMetadata?: McpAuthorizationServerMetadata | undefined;
  private _canonicalResource?: string | undefined;

  constructor(name: string, config: McpHttpConfig, options: HttpMcpConnectionOptions = {}) {
    this.name = name;
    this.config = config;
    this._options = options;
    this._oauthStorage = options.oauthStorage ?? new InMemoryMcpOAuthStorage();
  }

  get state(): McpConnectionState {
    return this._state;
  }

  get revision(): McpProtocolRevision | undefined {
    return this._revision;
  }

  private async _getAuthHeaders(): Promise<Record<string, string>> {
    if (this.config.auth?.type === "bearer" && this.config.auth.tokenEnv) {
      const token = process.env[this.config.auth.tokenEnv];
      if (token) {
        return { Authorization: `Bearer ${token}` };
      }
    }

    if (this.config.auth?.type === "oauth") {
      if (!this._asMetadata || !this._canonicalResource) {
        const prm = await discoverProtectedResourceMetadata(this.config.url);
        this._canonicalResource = prm.resource;
        const asUrl = prm.authorizationServers[0];
        if (!asUrl) {
          throw new Error(
            `No authorization servers found in Protected Resource Metadata for '${this.config.url}'`,
          );
        }
        this._asMetadata = await discoverAuthorizationServerMetadata(asUrl);
      }

      const existing = await this._oauthStorage.getTokens(
        this._asMetadata.issuer,
        this._canonicalResource,
      );

      if (existing) {
        const isExpired =
          existing.expiresAt && new Date(existing.expiresAt).getTime() <= Date.now() + 30000;
        if (isExpired && existing.refreshToken) {
          try {
            const refreshed = await refreshOAuthTokens({
              asMetadata: this._asMetadata,
              canonicalResource: this._canonicalResource,
              refreshToken: existing.refreshToken,
              clientId: this.config.auth.clientId,
              clientSecret: this.config.auth.clientSecret,
              storage: this._oauthStorage,
            });
            return { Authorization: `Bearer ${refreshed.accessToken}` };
          } catch {
            // Refresh failed, proceed to re-auth
          }
        } else if (!isExpired) {
          return { Authorization: `Bearer ${existing.accessToken}` };
        }
      }

      const tokens = await performOAuthFlow({
        serverUrl: this.config.url,
        asMetadata: this._asMetadata,
        canonicalResource: this._canonicalResource,
        clientId: this.config.auth.clientId,
        clientSecret: this.config.auth.clientSecret,
        scope: this.config.auth.scope,
        storage: this._oauthStorage,
        onAuthorizeUrl: this._options.onAuthorizeUrl,
      });

      return { Authorization: `Bearer ${tokens.accessToken}` };
    }

    return {};
  }

  /**
   * Performs protocol version negotiation per MCP.md §2:
   * "Negotiate 2026-07-28 first. Fall back to the 2025-11-25 handshake if the server
   *  rejects or omits server/discover and responds to initialize."
   */
  async start(): Promise<void> {
    if (this._state === "ready") return;
    this._state = "starting";

    const targetUrl = new URL(this.config.url);
    const timeoutMs = this.config.timeoutMs ?? 20000;

    // 1. Probe 2026-07-28 stateless server/discover
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 5000));

      const authHeaders = await this._getAuthHeaders();
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        ...authHeaders,
      };

      const res = await fetch(targetUrl.href, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: this._nextRequestId++,
          method: "server/discover",
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            clientCapabilities: { tools: {} },
          },
        }),
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (res.ok) {
        const data = (await res.json()) as {
          result?: { protocolVersion?: string; capabilities?: unknown };
          error?: unknown;
        };
        if (data.result && !data.error) {
          this._revision = "2026-07-28";
          this._state = "ready";
          return;
        }
      }
    } catch {
      // Discover probe failed, proceed to 2025-11-25 handshake fallback
    }

    // 2. Fall back to 2025-11-25 handshake via SDK Client and StreamableHTTPClientTransport
    try {
      const authHeaders = await this._getAuthHeaders();
      const headers: Record<string, string> = { ...authHeaders };

      this._transport = new StreamableHTTPClientTransport(targetUrl, {
        requestInit: {
          headers,
        },
      });

      this._client = new Client({ name: "rylow", version: RYLOW_VERSION });

      const connectPromise = this._client.connect(this._transport);
      let timer: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(`MCP HTTP server '${this.name}' failed to connect within ${timeoutMs}ms`),
            ),
          timeoutMs,
        );
      });

      try {
        await Promise.race([connectPromise, timeoutPromise]);
      } finally {
        if (timer) clearTimeout(timer);
      }

      this._revision = "2025-11-25";
      this._state = "ready";
    } catch (err) {
      this._state = "error";
      await this.stop().catch(() => {});
      throw err;
    }
  }

  async listTools(signal?: AbortSignal): Promise<McpToolDef[]> {
    if (this._state !== "ready") {
      await this.start();
    }

    // 2026-07-28 stateless listTools
    if (this._revision === "2026-07-28") {
      const authHeaders = await this._getAuthHeaders();
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        ...authHeaders,
      };

      const res = await fetch(this.config.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: this._nextRequestId++,
          method: "tools/list",
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            clientCapabilities: { tools: {} },
          },
        }),
        signal: signal ?? null,
      });

      if (!res.ok) {
        throw new Error(
          `MCP HTTP tools/list failed on server '${this.name}' with HTTP ${res.status}`,
        );
      }

      const json = (await res.json()) as {
        result?: { tools?: McpToolDef[] };
        error?: { message?: string };
      };
      if (json.error) {
        throw new Error(json.error.message ?? `MCP tools/list failed on server '${this.name}'`);
      }

      return json.result?.tools ?? [];
    }

    // 2025-11-25 handshake via SDK Client
    if (!this._client) {
      throw new Error(`MCP HTTP server '${this.name}' is not connected`);
    }

    const res = await this._client.listTools(undefined, signal ? { signal } : undefined);
    return (res.tools ?? []).map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: (t.inputSchema as Record<string, unknown>) ?? {
        type: "object",
      },
      annotations: t.annotations as McpToolDef["annotations"],
    }));
  }

  async callTool(name: string, args: unknown, signal?: AbortSignal): Promise<McpCallResult> {
    if (this._state !== "ready") {
      await this.start();
    }

    // 2026-07-28 stateless tools/call with MRTR loop support
    if (this._revision === "2026-07-28") {
      return this._callTool2026(name, args, signal);
    }

    // 2025-11-25 handshake path via SDK Client
    if (!this._client) {
      throw new Error(`MCP HTTP server '${this.name}' is not connected`);
    }

    const isReadOnly =
      name.startsWith("get_") ||
      name.startsWith("read_") ||
      name.startsWith("list_") ||
      name.startsWith("search_");

    try {
      const res = await this._client.callTool(
        {
          name,
          arguments: args && typeof args === "object" ? (args as Record<string, unknown>) : {},
        },
        signal ? { signal } : undefined,
      );

      const content: McpCallResult["content"] = [];
      if (Array.isArray(res.content)) {
        for (const item of res.content) {
          if (typeof item === "object" && item !== null) {
            const typed = item as Record<string, unknown>;
            if (typed.type === "text" && typeof typed.text === "string") {
              content.push({ type: "text", text: typed.text });
            } else if (typed.type === "image") {
              content.push({
                type: "image",
                data: typed.data as string,
                mimeType: typed.mimeType as string,
              });
            } else if (typed.type === "resource") {
              content.push({
                type: "resource",
                uri: typed.uri as string,
                text: typed.text as string,
              });
            }
          }
        }
      }

      // Backward compatibility rule per MCP.md §1:
      // "Clients MUST treat a missing resultType from older servers as complete"
      const resultType =
        (res as unknown as { resultType?: "complete" | "input_required" }).resultType ?? "complete";

      return {
        content,
        isError: Boolean(res.isError),
        resultType,
      };
    } catch (err) {
      // Stream break recovery rule per MCP.md §4:
      // Only R0 tools are auto-reissued. Others surface TOOL_INTERRUPTED.
      if (!isReadOnly) {
        throw new Error(
          `TOOL_INTERRUPTED: Stream broke during non-idempotent tool call '${name}' on server '${this.name}'`,
        );
      }
      throw err;
    }
  }

  private async _callTool2026(
    name: string,
    args: unknown,
    signal?: AbortSignal,
  ): Promise<McpCallResult> {
    const isReadOnly =
      name.startsWith("get_") ||
      name.startsWith("read_") ||
      name.startsWith("list_") ||
      name.startsWith("search_");

    const authHeaders = await this._getAuthHeaders();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "MCP-Protocol-Version": "2026-07-28",
      ...authHeaders,
    };

    let currentPayload: Record<string, unknown> = {
      jsonrpc: "2.0",
      id: this._nextRequestId++,
      method: "tools/call",
      params: {
        name,
        arguments: args ?? {},
      },
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        clientCapabilities: { tools: {} },
      },
    };

    // MRTR loop capped at 5 rounds per MCP.md §4
    for (let round = 0; round < 5; round++) {
      let res: Response;
      try {
        res = await fetch(this.config.url, {
          method: "POST",
          headers,
          body: JSON.stringify(currentPayload),
          signal: signal ?? null,
        });
      } catch (networkErr) {
        // Stream break recovery rule per MCP.md §4:
        // Only R0 tools are auto-reissued. Others surface TOOL_INTERRUPTED.
        if (!isReadOnly) {
          throw new Error(
            `TOOL_INTERRUPTED: Stream broke during non-idempotent tool call '${name}' on server '${this.name}'`,
          );
        }
        // Auto-reissue read-only request once
        try {
          res = await fetch(this.config.url, {
            method: "POST",
            headers,
            body: JSON.stringify(currentPayload),
            signal: signal ?? null,
          });
        } catch {
          throw networkErr;
        }
      }

      if (!res.ok) {
        throw new Error(
          `MCP HTTP tools/call failed on server '${this.name}' with HTTP ${res.status}`,
        );
      }

      const json = (await res.json()) as {
        result?: {
          resultType?: "complete" | "input_required";
          inputRequests?: unknown[];
          content?: Array<{ type: "text" | "image" | "resource"; text?: string }>;
          isError?: boolean;
        };
        error?: { message?: string };
      };

      if (json.error) {
        throw new Error(json.error.message ?? `MCP tools/call error on server '${this.name}'`);
      }

      const result = json.result;
      const resultType = result?.resultType ?? "complete";

      // MRTR: server requests input
      if (resultType === "input_required" && result?.inputRequests) {
        if (!this._options.onInputRequired) {
          throw new Error(
            `MCP_INPUT_REQUIRED: Server '${this.name}' requested input but no input handler was provided`,
          );
        }

        const inputResponses = await this._options.onInputRequired(result.inputRequests);
        currentPayload = {
          jsonrpc: "2.0",
          id: this._nextRequestId++,
          method: "tools/call",
          params: {
            name,
            arguments: args ?? {},
            inputResponses,
          },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            clientCapabilities: { tools: {} },
          },
        };
        continue;
      }

      // Complete
      const content: McpCallResult["content"] = [];
      if (Array.isArray(result?.content)) {
        for (const item of result.content) {
          if (item.type === "text" && typeof item.text === "string") {
            content.push({ type: "text", text: item.text });
          }
        }
      }

      return {
        content,
        isError: Boolean(result?.isError),
        resultType: "complete",
      };
    }

    throw new Error(
      `MRTR_EXHAUSTED: Exceeded maximum 5 MRTR input rounds on server '${this.name}'`,
    );
  }

  async stop(): Promise<void> {
    if (this._state !== "error") {
      this._state = "stopped";
    }
    try {
      if (this._client) {
        await this._client.close();
      }
    } catch {
      // Ignore close errors
    } finally {
      this._client = undefined;
      this._transport = undefined;
    }
  }
}
