import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { RYLOW_VERSION } from "@rylow/protocol";
import { parseMcpContent, toResourceContents } from "./content.js";
import { buildMcpStdioEnv } from "./env.js";
import {
  isConnectionClosedError,
  ReconnectBackoff,
  runRecoverable,
  toolTimeoutMs,
} from "./resilience.js";
import type {
  McpCallOptions,
  McpCallResult,
  McpConnection,
  McpConnectionState,
  McpPromptInfo,
  McpProtocolRevision,
  McpResourceContent,
  McpResourceInfo,
  McpStdioConfig,
  McpToolDef,
} from "./types.js";

export interface StdioMcpConnectionOptions {
  /** Fallback per-call timeout when the server config has none. */
  defaultToolTimeoutMs?: number | undefined;
  backoffBaseMs?: number | undefined;
  now?: (() => number) | undefined;
}

export class StdioMcpConnection implements McpConnection {
  readonly name: string;
  readonly config: McpStdioConfig;
  onToolsChanged?: (() => void) | undefined;
  private _state: McpConnectionState = "disabled";
  private _revision?: McpProtocolRevision | undefined;
  private _client?: Client | undefined;
  private _stderrBuffer: string[] = [];
  private _starting?: Promise<void> | undefined;
  private _lastError?: string | undefined;
  private readonly _backoff: ReconnectBackoff;
  private readonly _options: StdioMcpConnectionOptions;

  constructor(name: string, config: McpStdioConfig, options: StdioMcpConnectionOptions = {}) {
    this.name = name;
    this.config = config;
    this._options = options;
    this._backoff = new ReconnectBackoff(options.backoffBaseMs, undefined, options.now);
  }

  get state(): McpConnectionState {
    return this._state;
  }

  get revision(): McpProtocolRevision | undefined {
    return this._revision;
  }

  get stderr(): string[] {
    return [...this._stderrBuffer];
  }

  get lastError(): string | undefined {
    return this._lastError;
  }

  /** Starts the server once; callers that arrive meanwhile share the same attempt. */
  start(): Promise<void> {
    if (this._state === "ready" && this._client) return Promise.resolve();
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

    try {
      const env = buildMcpStdioEnv(this.config.env);
      const transport = new StdioClientTransport({
        command: this.config.command,
        args: this.config.args ?? [],
        env,
        ...(this.config.cwd ? { cwd: this.config.cwd } : {}),
        stderr: "pipe",
      });

      transport.stderr?.on("data", (chunk: Buffer) => {
        this._stderrBuffer.push(chunk.toString("utf8"));
        if (this._stderrBuffer.length > 500) {
          this._stderrBuffer.shift();
        }
      });

      const client = new Client(
        { name: "rylow", version: RYLOW_VERSION },
        {
          listChanged: {
            tools: {
              autoRefresh: false,
              onChanged: () => this.onToolsChanged?.(),
            },
          },
        },
      );
      this._client = client;
      // Child died or pipe closed: drop the client so the next call reconnects.
      client.onclose = () => {
        if (this._client !== client) return;
        this._lastError = "server exited";
        this._client = undefined;
        if (this._state === "ready") this._state = "error";
      };

      const timeoutMs = this.config.timeoutMs ?? 20000;
      const connectPromise = client.connect(transport);
      let timeoutTimer: NodeJS.Timeout | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutTimer = setTimeout(
          () =>
            reject(
              new Error(`MCP stdio server '${this.name}' failed to connect within ${timeoutMs}ms`),
            ),
          timeoutMs,
        );
      });

      try {
        await Promise.race([connectPromise, timeoutPromise]);
      } finally {
        if (timeoutTimer) clearTimeout(timeoutTimer);
      }

      const version = client.getNegotiatedProtocolVersion();
      this._revision = version === "2026-07-28" ? version : "2025-11-25";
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

  private async _drop(): Promise<void> {
    const client = this._client;
    this._client = undefined;
    if (this._state === "ready") this._state = "error";
    await client?.close().catch(() => {});
  }

  private _live(): Client {
    if (!this._client) throw new Error(`MCP server '${this.name}' is not connected`);
    return this._client;
  }

  async listTools(signal?: AbortSignal): Promise<McpToolDef[]> {
    const res = await runRecoverable({
      label: "tool list",
      toolName: "tools/list",
      timeoutMs: this.config.timeoutMs ?? 20000,
      signal,
      idempotent: true,
      ensure: () => this.start(),
      invalidate: () => this._drop(),
      classify: (err) => (isConnectionClosedError(err) ? "retry-always" : "none"),
      // The SDK follows nextCursor itself, so every page is returned.
      op: (o) => this._live().listTools(undefined, { signal: o.signal, timeout: o.timeout }),
    });
    return (res.tools ?? []).map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: (t.inputSchema as Record<string, unknown>) ?? {
        type: "object",
      },
      annotations: t.annotations as McpToolDef["annotations"],
    }));
  }

  async listResources(signal?: AbortSignal): Promise<McpResourceInfo[]> {
    const res = await runRecoverable({
      label: "resource list",
      toolName: "resources/list",
      timeoutMs: this.config.timeoutMs ?? 20000,
      signal,
      idempotent: true,
      ensure: () => this.start(),
      invalidate: () => this._drop(),
      classify: (err) => (isConnectionClosedError(err) ? "retry-always" : "none"),
      op: (o) => this._live().listResources(undefined, { signal: o.signal, timeout: o.timeout }),
    });
    return (res.resources ?? []).map((r) => ({
      uri: r.uri,
      name: r.name,
      description: r.description,
      mimeType: r.mimeType,
    }));
  }

  async readResource(uri: string, signal?: AbortSignal): Promise<McpResourceContent[]> {
    const res = await runRecoverable({
      label: "resource",
      toolName: uri,
      timeoutMs: this.config.timeoutMs ?? 20000,
      signal,
      idempotent: true,
      ensure: () => this.start(),
      invalidate: () => this._drop(),
      classify: (err) => (isConnectionClosedError(err) ? "retry-always" : "none"),
      op: (o) => this._live().readResource({ uri }, { signal: o.signal, timeout: o.timeout }),
    });
    return toResourceContents(res.contents as unknown[]);
  }

  async listPrompts(signal?: AbortSignal): Promise<McpPromptInfo[]> {
    const res = await runRecoverable({
      label: "prompt list",
      toolName: "prompts/list",
      timeoutMs: this.config.timeoutMs ?? 20000,
      signal,
      idempotent: true,
      ensure: () => this.start(),
      invalidate: () => this._drop(),
      classify: (err) => (isConnectionClosedError(err) ? "retry-always" : "none"),
      op: (o) => this._live().listPrompts(undefined, { signal: o.signal, timeout: o.timeout }),
    });
    return (res.prompts ?? []) as McpPromptInfo[];
  }

  async callTool(
    name: string,
    args: unknown,
    signal?: AbortSignal,
    options: McpCallOptions = {},
  ): Promise<McpCallResult> {
    const res = await runRecoverable({
      label: "tool",
      toolName: name,
      timeoutMs: toolTimeoutMs({
        toolTimeoutMs: this.config.toolTimeoutMs ?? this._options.defaultToolTimeoutMs,
      }),
      signal,
      idempotent: options.idempotent === true,
      ensure: () => this.start(),
      invalidate: () => this._drop(),
      classify: (err) => (isConnectionClosedError(err) ? "retry-if-idempotent" : "none"),
      op: (o) =>
        this._live().callTool(
          {
            name,
            arguments: args && typeof args === "object" ? (args as Record<string, unknown>) : {},
          },
          { signal: o.signal, timeout: o.timeout },
        ),
    });

    return {
      content: parseMcpContent(res.content),
      isError: Boolean(res.isError),
      resultType: (res as unknown as { resultType?: "complete" | "input_required" }).resultType,
    };
  }

  async stop(): Promise<void> {
    this._state = "stopped";
    const client = this._client;
    this._client = undefined;
    try {
      await client?.close();
    } catch {
      // Ignore close errors
    }
  }
}
