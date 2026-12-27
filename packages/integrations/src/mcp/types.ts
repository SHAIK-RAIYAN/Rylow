export type McpServerType = "stdio" | "http";

export type McpConnectionState =
  | "disabled"
  | "starting"
  | "ready"
  | "needs-auth"
  | "error"
  | "stopped";

export type McpProtocolRevision = "2026-07-28" | "2025-11-25";

export interface McpStdioConfig {
  type: "stdio";
  command: string;
  args?: string[] | undefined;
  env?: Record<string, string> | undefined;
  cwd?: string | undefined;
  /** Connect timeout in ms. */
  timeoutMs?: number | undefined;
  /** Per-call timeout for tool calls in ms (default 120000). */
  toolTimeoutMs?: number | undefined;
  permission?: "ask" | "allow" | "deny" | undefined;
  toolPermissions?: Record<string, "ask" | "allow" | "deny"> | undefined;
  tools?:
    | {
        allow?: string[] | undefined;
        deny?: string[] | undefined;
      }
    | undefined;
  exposure?: "eager" | "lazy" | undefined;
  /** Per-tool risk override (tool name -> R0..R3). Project-scope servers can only raise risk. */
  toolRisk?: Record<string, "R0" | "R1" | "R2" | "R3"> | undefined;
  /** false skips the server entirely. */
  enabled?: boolean | undefined;
}

export interface McpHttpConfig {
  type: "http";
  url: string;
  auth?:
    | {
        type: "oauth" | "bearer";
        tokenEnv?: string | undefined;
        clientId?: string | undefined;
        clientSecret?: string | undefined;
        scope?: string | undefined;
      }
    | undefined;
  /** Connect timeout in ms. */
  timeoutMs?: number | undefined;
  /** Per-call timeout for tool calls in ms (default 120000). */
  toolTimeoutMs?: number | undefined;
  permission?: "ask" | "allow" | "deny" | undefined;
  toolPermissions?: Record<string, "ask" | "allow" | "deny"> | undefined;
  tools?:
    | {
        allow?: string[] | undefined;
        deny?: string[] | undefined;
      }
    | undefined;
  exposure?: "eager" | "lazy" | undefined;
  /** Per-tool risk override (tool name -> R0..R3). Project-scope servers can only raise risk. */
  toolRisk?: Record<string, "R0" | "R1" | "R2" | "R3"> | undefined;
  /** false skips the server entirely. */
  enabled?: boolean | undefined;
}

export type McpServerConfig = McpStdioConfig | McpHttpConfig;

export interface McpToolDef {
  name: string;
  description?: string | undefined;
  inputSchema: Record<string, unknown>;
  annotations?:
    | {
        readOnlyHint?: boolean | undefined;
        destructiveHint?: boolean | undefined;
      }
    | undefined;
}

export interface McpCallResult {
  content: Array<{
    type: "text" | "image" | "resource";
    text?: string | undefined;
    data?: string | undefined;
    mimeType?: string | undefined;
    uri?: string | undefined;
  }>;
  isError?: boolean | undefined;
  resultType?: "complete" | "input_required" | undefined;
  inputRequests?: unknown[] | undefined;
}

export interface McpCallOptions {
  /** True when repeating the call after a reconnect cannot cause harm (read-only tool). */
  idempotent?: boolean | undefined;
}

export interface McpResourceInfo {
  uri: string;
  name?: string | undefined;
  description?: string | undefined;
  mimeType?: string | undefined;
}

export interface McpResourceContent {
  uri: string;
  mimeType?: string | undefined;
  /** Text content; empty for binary resources. */
  text: string;
  /** True when the resource was binary (base64 blob) and was not returned. */
  binary?: boolean | undefined;
}

export interface McpPromptInfo {
  name: string;
  description?: string | undefined;
  arguments?:
    | Array<{ name: string; description?: string | undefined; required?: boolean | undefined }>
    | undefined;
}

export interface McpConnection {
  readonly name: string;
  readonly state: McpConnectionState;
  readonly revision?: McpProtocolRevision | undefined;
  start(): Promise<void>;
  listTools(signal?: AbortSignal): Promise<McpToolDef[]>;
  callTool(
    name: string,
    args: unknown,
    signal?: AbortSignal,
    options?: McpCallOptions,
  ): Promise<McpCallResult>;
  /** Read-only resources and prompts (optional: a server may not offer them). */
  listResources?(signal?: AbortSignal): Promise<McpResourceInfo[]>;
  readResource?(uri: string, signal?: AbortSignal): Promise<McpResourceContent[]>;
  listPrompts?(signal?: AbortSignal): Promise<McpPromptInfo[]>;
  /** Last connect or connection error, if the server is not healthy. */
  readonly lastError?: string | undefined;
  /** Called when the server says its tool list changed. */
  onToolsChanged?: (() => void) | undefined;
  stop(): Promise<void>;
}
