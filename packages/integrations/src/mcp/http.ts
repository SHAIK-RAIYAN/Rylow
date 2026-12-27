import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { RYLOW_VERSION } from "@rylow/protocol";
import { parseMcpContent, toResourceContents } from "./content.js";
import {
  discoverAuthorizationServerMetadata,
  discoverProtectedResourceMetadata,
  InMemoryMcpOAuthStorage,
  type McpAuthorizationServerMetadata,
  type McpOAuthStorage,
  performOAuthFlow,
  refreshOAuthTokens,
} from "./oauth.js";
import {
  isConnectionClosedError,
  isSessionExpiredError,
  ReconnectBackoff,
  type RecoveryVerdict,
  runRecoverable,
  toolTimeoutMs,
} from "./resilience.js";
import type {
  McpCallOptions,
  McpCallResult,
  McpConnection,
  McpConnectionState,
  McpHttpConfig,
  McpPromptInfo,
  McpProtocolRevision,
  McpResourceContent,
  McpResourceInfo,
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
  /** Fallback per-call timeout when the server config has none. */
  defaultToolTimeoutMs?: number | undefined;
  backoffBaseMs?: number | undefined;
  now?: (() => number) | undefined;
}

const REQUEST_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  clientCapabilities: { tools: {} },
};

const MAX_LIST_PAGES = 50;

/** Reads a JSON-RPC reply that is either plain JSON or a short SSE stream. */
async function readRpcBody(res: Response): Promise<unknown> {
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("text/event-stream")) return res.json();
  const text = await res.text();
  let last: unknown;
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      const msg = JSON.parse(data) as { result?: unknown; error?: unknown };
      if (msg.result !== undefined || msg.error !== undefined) last = msg;
    } catch {
      // Ignore non-JSON events
    }
  }
  if (last === undefined) throw new Error("MCP server sent no reply");
  return last;
}

/**
 * MCP client connection for Streamable HTTP servers.
 * Negotiates 2026-07-28 (stateless with MRTR) first, falling back to 2025-11-25 handshake.
 * Normative reference: MCP.md §1, §2, §4
 */
export class HttpMcpConnection implements McpConnection {
  readonly name: string;
  readonly config: McpHttpConfig;
  onToolsChanged?: (() => void) | undefined;
  private _state: McpConnectionState = "disabled";
  private _revision?: McpProtocolRevision | undefined;
  private _client?: Client | undefined;
  private _nextRequestId = 1;
  private _options: HttpMcpConnectionOptions;
  private _oauthStorage: McpOAuthStorage;
  private _asMetadata?: McpAuthorizationServerMetadata | undefined;
  private _canonicalResource?: string | undefined;
  private _sessionId?: string | undefined;
  private _starting?: Promise<void> | undefined;
  private _lastError?: string | undefined;
  private readonly _backoff: ReconnectBackoff;

  constructor(name: string, config: McpHttpConfig, options: HttpMcpConnectionOptions = {}) {
    this.name = name;
    this.config = config;
    this._options = options;
    this._oauthStorage = options.oauthStorage ?? new InMemoryMcpOAuthStorage();
    this._backoff = new ReconnectBackoff(options.backoffBaseMs, undefined, options.now);
  }

  get state(): McpConnectionState {
    return this._state;
  }

  get revision(): McpProtocolRevision | undefined {
    return this._revision;
  }

  get lastError(): string | undefined {
    return this._lastError;
  }

  /** force: the server refused the token (HTTP 401), so refresh or sign in again. */
  private async _getAuthHeaders(force = false): Promise<Record<string, string>> {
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
        if ((isExpired || force) && existing.refreshToken) {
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
        } else if (!isExpired && !force) {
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
   * Callers that arrive while a start is running share the same attempt.
   */
  start(): Promise<void> {
    if (this._state === "ready") return Promise.resolve();
    this._starting ??= this._start().finally(() => {
      this._starting = undefined;
    });
    return this._starting;
  }

  private async _start(): Promise<void> {
    const wait = this._backoff.remaining();
    if (wait > 0) {
      throw new Error(
        `MCP server '${this.name}' is reconnecting. Try again in ${Math.ceil(wait / 1000)}s.`,
      );
    }
    this._state = "starting";

    const targetUrl = new URL(this.config.url);
    const timeoutMs = this.config.timeoutMs ?? 20000;

    // Sign in first, outside the probe timer: a sign-in problem is not a probe failure.
    try {
      await this._getAuthHeaders();
    } catch (err) {
      this._state = this.config.auth?.type === "oauth" ? "needs-auth" : "error";
      this._lastError = err instanceof Error ? err.message : String(err);
      throw err;
    }

    // 1. Probe 2026-07-28 stateless server/discover
    try {
      const res = await this._post(
        {
          jsonrpc: "2.0",
          id: this._nextRequestId++,
          method: "server/discover",
          params: { _meta: REQUEST_META },
        },
        AbortSignal.timeout(Math.min(timeoutMs, 5000)),
      );
      if (res.ok) {
        const data = (await readRpcBody(res)) as { result?: unknown; error?: unknown };
        if (data.result && !data.error) {
          this._revision = "2026-07-28";
          this._state = "ready";
          this._lastError = undefined;
          this._backoff.succeeded();
          return;
        }
      }
    } catch {
      // Discover probe failed, proceed to 2025-11-25 handshake fallback
    }

    // 2. Fall back to 2025-11-25 handshake via SDK Client and StreamableHTTPClientTransport
    try {
      // Auth headers are added per request, so a refreshed token is always used.
      const authedFetch: typeof fetch = async (input, init) => {
        const headers = new Headers(init?.headers);
        for (const [k, v] of Object.entries(await this._getAuthHeaders())) headers.set(k, v);
        const res = await fetch(input, { ...init, headers });
        if (res.status !== 401 || this.config.auth?.type !== "oauth") return res;
        // The token was refused: refresh it (or sign in again) and try once more.
        await res.body?.cancel().catch(() => {});
        for (const [k, v] of Object.entries(await this._getAuthHeaders(true))) headers.set(k, v);
        return fetch(input, { ...init, headers });
      };
      const transport = new StreamableHTTPClientTransport(targetUrl, { fetch: authedFetch });

      const client = new Client(
        { name: "rylow", version: RYLOW_VERSION },
        {
          listChanged: {
            tools: { autoRefresh: false, onChanged: () => this.onToolsChanged?.() },
          },
        },
      );
      this._client = client;
      client.onclose = () => {
        if (this._client !== client) return;
        this._lastError = "connection closed";
        this._client = undefined;
        if (this._state === "ready") this._state = "error";
      };

      const connectPromise = client.connect(transport);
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
      this._lastError = undefined;
      this._backoff.succeeded();
    } catch (err) {
      this._lastError = err instanceof Error ? err.message : String(err);
      this._backoff.failed();
      await this.stop().catch(() => {});
      this._state = "error";
      throw err;
    }
  }

  /** One POST with the shared headers (Accept, version, session id, auth). */
  private async _post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      ...(await this._getAuthHeaders()),
    };
    if (this._sessionId) headers["Mcp-Session-Id"] = this._sessionId;
    const send = (h: Record<string, string>) =>
      fetch(this.config.url, {
        method: "POST",
        headers: h,
        body: JSON.stringify(body),
        signal: signal ?? null,
      });
    let res = await send(headers);
    if (res.status === 401 && this.config.auth?.type === "oauth") {
      await res.body?.cancel().catch(() => {});
      res = await send({ ...headers, ...(await this._getAuthHeaders(true)) });
    }
    const sid = res.headers.get("mcp-session-id");
    if (sid) this._sessionId = sid;
    return res;
  }

  /** Stateless 2026 request. HTTP 404 means the session expired. */
  private async _rpc2026(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ result?: Record<string, unknown> | undefined }> {
    const res = await this._post(
      {
        jsonrpc: "2.0",
        id: this._nextRequestId++,
        method,
        params: { ...params, _meta: REQUEST_META },
      },
      signal,
    );
    if (res.status === 404) {
      await res.body?.cancel().catch(() => {});
      throw Object.assign(new Error(`MCP session expired on server '${this.name}' (HTTP 404)`), {
        data: { status: 404 },
      });
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`MCP HTTP ${method} failed on server '${this.name}' with HTTP ${res.status}`);
    }
    const json = (await readRpcBody(res)) as {
      result?: Record<string, unknown>;
      error?: { message?: string };
    };
    if (json.error) {
      throw new Error(json.error.message ?? `MCP ${method} failed on server '${this.name}'`);
    }
    return { result: json.result };
  }

  /** Forgets the session and connection so the next ensure() starts fresh. */
  private async _reset(): Promise<void> {
    this._sessionId = undefined;
    const client = this._client;
    this._client = undefined;
    this._state = "stopped";
    await client?.close().catch(() => {});
  }

  private _classify(err: unknown): RecoveryVerdict {
    // 404: the server never ran the request, so repeating it is always safe.
    if (isSessionExpiredError(err)) return "retry-always";
    if (isConnectionClosedError(err) || err instanceof TypeError) return "retry-if-idempotent";
    return "none";
  }

  private _live(): Client {
    if (!this._client) throw new Error(`MCP HTTP server '${this.name}' is not connected`);
    return this._client;
  }

  async listTools(signal?: AbortSignal): Promise<McpToolDef[]> {
    return runRecoverable({
      label: "tool list",
      toolName: "tools/list",
      timeoutMs: this.config.timeoutMs ?? 20000,
      signal,
      idempotent: true,
      ensure: () => this.start(),
      invalidate: () => this._reset(),
      classify: (e) => this._classify(e),
      op: async (o) => {
        if (this._revision === "2026-07-28") {
          const tools: McpToolDef[] = [];
          let cursor: string | undefined;
          for (let page = 0; page < MAX_LIST_PAGES; page++) {
            const { result } = await this._rpc2026(
              "tools/list",
              cursor ? { cursor } : {},
              o.signal,
            );
            tools.push(...((result?.tools as McpToolDef[] | undefined) ?? []));
            const next = result?.nextCursor;
            if (typeof next !== "string" || next === "") break;
            cursor = next;
          }
          return tools;
        }
        // The SDK follows nextCursor itself, so every page is returned.
        const res = await this._live().listTools(undefined, {
          signal: o.signal,
          timeout: o.timeout,
        });
        return (res.tools ?? []).map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: (t.inputSchema as Record<string, unknown>) ?? {
            type: "object",
          },
          annotations: t.annotations as McpToolDef["annotations"],
        }));
      },
    });
  }

  /** Runs a read-only list or read request on either protocol revision. */
  private _readOnlyRequest<T>(
    toolName: string,
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    viaSdk: (client: Client, o: { signal: AbortSignal; timeout: number }) => Promise<T>,
  ): Promise<T> {
    return runRecoverable({
      label: "request",
      toolName,
      timeoutMs: this.config.timeoutMs ?? 20000,
      signal,
      idempotent: true,
      ensure: () => this.start(),
      invalidate: () => this._reset(),
      classify: (e) => this._classify(e),
      op: async (o) => {
        if (this._revision === "2026-07-28") {
          return (await this._rpc2026(method, params, o.signal)).result as T;
        }
        return viaSdk(this._live(), o);
      },
    });
  }

  async listResources(signal?: AbortSignal): Promise<McpResourceInfo[]> {
    const res = await this._readOnlyRequest<{ resources?: McpResourceInfo[] }>(
      "resources/list",
      "resources/list",
      {},
      signal,
      (c, o) => c.listResources(undefined, o) as Promise<{ resources?: McpResourceInfo[] }>,
    );
    return (res?.resources ?? []).map((r) => ({
      uri: r.uri,
      name: r.name,
      description: r.description,
      mimeType: r.mimeType,
    }));
  }

  async readResource(uri: string, signal?: AbortSignal): Promise<McpResourceContent[]> {
    const res = await this._readOnlyRequest<{ contents?: unknown[] }>(
      uri,
      "resources/read",
      { uri },
      signal,
      (c, o) => c.readResource({ uri }, o) as Promise<{ contents?: unknown[] }>,
    );
    return toResourceContents(res?.contents);
  }

  async listPrompts(signal?: AbortSignal): Promise<McpPromptInfo[]> {
    const res = await this._readOnlyRequest<{ prompts?: McpPromptInfo[] }>(
      "prompts/list",
      "prompts/list",
      {},
      signal,
      (c, o) => c.listPrompts(undefined, o) as Promise<{ prompts?: McpPromptInfo[] }>,
    );
    return res?.prompts ?? [];
  }

  async callTool(
    name: string,
    args: unknown,
    signal?: AbortSignal,
    options: McpCallOptions = {},
  ): Promise<McpCallResult> {
    // Without a hint, guess from the name: only obvious reads are repeated after a dropped stream.
    const idempotent = options.idempotent ?? /^(get|read|list|search)_/.test(name);
    return runRecoverable({
      label: "tool",
      toolName: name,
      timeoutMs: toolTimeoutMs({
        toolTimeoutMs: this.config.toolTimeoutMs ?? this._options.defaultToolTimeoutMs,
      }),
      signal,
      idempotent,
      ensure: () => this.start(),
      invalidate: () => this._reset(),
      classify: (e) => this._classify(e),
      op: async (o) => {
        if (this._revision === "2026-07-28") return this._callTool2026(name, args, o.signal);
        const res = await this._live().callTool(
          {
            name,
            arguments: args && typeof args === "object" ? (args as Record<string, unknown>) : {},
          },
          { signal: o.signal, timeout: o.timeout },
        );
        // Backward compatibility rule per MCP.md §1: a missing resultType means complete.
        const resultType =
          (res as unknown as { resultType?: "complete" | "input_required" }).resultType ??
          "complete";
        return { content: parseMcpContent(res.content), isError: Boolean(res.isError), resultType };
      },
    });
  }

  private async _callTool2026(
    name: string,
    args: unknown,
    signal: AbortSignal,
  ): Promise<McpCallResult> {
    let inputResponses: unknown;
    // MRTR loop capped at 5 rounds per MCP.md §4
    for (let round = 0; round < 5; round++) {
      const { result } = await this._rpc2026(
        "tools/call",
        {
          name,
          arguments: args ?? {},
          ...(inputResponses === undefined ? {} : { inputResponses }),
        },
        signal,
      );
      const resultType = (result?.resultType as string | undefined) ?? "complete";

      // MRTR: server requests input
      if (resultType === "input_required" && result?.inputRequests) {
        if (!this._options.onInputRequired) {
          throw new Error(
            `MCP_INPUT_REQUIRED: Server '${this.name}' requested input but no input handler was provided`,
          );
        }
        inputResponses = await this._options.onInputRequired(result.inputRequests as unknown[]);
        continue;
      }

      return {
        content: parseMcpContent(result?.content as Parameters<typeof parseMcpContent>[0]),
        isError: Boolean(result?.isError),
        resultType: "complete",
      };
    }

    throw new Error(
      `MRTR_EXHAUSTED: Exceeded maximum 5 MRTR input rounds on server '${this.name}'`,
    );
  }

  async stop(): Promise<void> {
    this._state = "stopped";
    this._sessionId = undefined;
    const client = this._client;
    this._client = undefined;
    try {
      await client?.close();
    } catch {
      // Ignore close errors
    }
  }
}
