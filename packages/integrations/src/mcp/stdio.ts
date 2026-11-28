import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { RYLOW_VERSION } from "@rylow/protocol";
import { buildMcpStdioEnv } from "./env.js";
import type {
  McpCallResult,
  McpConnection,
  McpConnectionState,
  McpProtocolRevision,
  McpStdioConfig,
  McpToolDef,
} from "./types.js";

export class StdioMcpConnection implements McpConnection {
  readonly name: string;
  readonly config: McpStdioConfig;
  private _state: McpConnectionState = "disabled";
  private _revision?: McpProtocolRevision | undefined;
  private _client?: Client | undefined;
  private _transport?: StdioClientTransport | undefined;
  private _stderrBuffer: string[] = [];

  constructor(name: string, config: McpStdioConfig) {
    this.name = name;
    this.config = config;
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

  async start(): Promise<void> {
    if (this._state === "ready" && this._client) {
      return;
    }
    if (this._state === "starting") {
      return;
    }

    this._state = "starting";

    try {
      const env = buildMcpStdioEnv(this.config.env);
      const _isWin = process.platform === "win32";

      // On Windows, if command is a batch/cmd file or needs resolution
      const command = this.config.command;

      this._transport = new StdioClientTransport({
        command,
        args: this.config.args ?? [],
        env,
        ...(this.config.cwd ? { cwd: this.config.cwd } : {}),
        stderr: "pipe",
      });

      if (this._transport.stderr) {
        this._transport.stderr.on("data", (chunk: Buffer) => {
          this._stderrBuffer.push(chunk.toString("utf8"));
          if (this._stderrBuffer.length > 500) {
            this._stderrBuffer.shift();
          }
        });
      }

      this._client = new Client({ name: "rylow", version: RYLOW_VERSION });

      const timeoutMs = this.config.timeoutMs ?? 20000;
      const connectPromise = this._client.connect(this._transport);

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

      const version = this._client.getNegotiatedProtocolVersion();
      if (version === "2026-07-28" || version === "2025-11-25") {
        this._revision = version;
      } else {
        this._revision = "2025-11-25";
      }

      this._state = "ready";
    } catch (err) {
      this._state = "error";
      await this.stop().catch(() => {});
      throw err;
    }
  }

  async listTools(signal?: AbortSignal): Promise<McpToolDef[]> {
    if (this._state !== "ready" || !this._client) {
      await this.start();
    }
    if (!this._client) {
      throw new Error(`MCP server '${this.name}' is not connected`);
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
    if (this._state !== "ready" || !this._client) {
      await this.start();
    }
    if (!this._client) {
      throw new Error(`MCP server '${this.name}' is not connected`);
    }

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

    return {
      content,
      isError: Boolean(res.isError),
      resultType: (res as unknown as { resultType?: "complete" | "input_required" }).resultType,
    };
  }

  async stop(): Promise<void> {
    this._state = "stopped";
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
