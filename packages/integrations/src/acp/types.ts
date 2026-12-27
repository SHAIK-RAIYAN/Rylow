import { z } from "zod";

// --- JSON-RPC 2.0 Base Types ---

export interface JsonRpcRequest<T = unknown> {
  jsonrpc: "2.0";
  id: string | number;
  method: string;
  params?: T;
}

export interface JsonRpcResponse<T = unknown> {
  jsonrpc: "2.0";
  /** null only on an error for a request whose id could not be read. */
  id: string | number | null;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface JsonRpcNotification<T = unknown> {
  jsonrpc: "2.0";
  method: string;
  params?: T;
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcResponse | JsonRpcNotification;

export const JSON_RPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

// --- ACP v1 Method Constants ---

export const ACP_METHODS = {
  INITIALIZE: "initialize",
  AUTHENTICATE: "authenticate",
  SESSION_NEW: "session/new",
  SESSION_LOAD: "session/load",
  SESSION_PROMPT: "session/prompt",
  SESSION_CANCEL: "session/cancel",
  SESSION_SET_MODE: "session/set_mode",
  SESSION_UPDATE: "session/update",
  REQUEST_PERMISSION: "session/request_permission",
  FS_READ_FILE: "fs/read_text_file",
  FS_WRITE_FILE: "fs/write_text_file",
} as const;

// --- ACP v1 wire schemas (https://agentclientprotocol.com) ---

export const ACP_PROTOCOL_VERSION = 1;

export const acpInitializeParamsSchema = z.object({
  protocolVersion: z.number().optional().default(1),
  clientInfo: z
    .object({ name: z.string(), title: z.string().optional(), version: z.string().optional() })
    .optional(),
  clientCapabilities: z.record(z.string(), z.unknown()).optional(),
});
export type AcpInitializeParams = z.infer<typeof acpInitializeParamsSchema>;

export interface AcpInitializeResult {
  protocolVersion: number;
  agentInfo: { name: string; title?: string; version: string };
  agentCapabilities: {
    loadSession: boolean;
    promptCapabilities: { image: boolean; audio: boolean; embeddedContext: boolean };
    mcpCapabilities: { http: boolean; sse: boolean };
  };
  authMethods: Array<{ id: string; name: string; description?: string }>;
}

export const acpAuthenticateParamsSchema = z.object({ methodId: z.string().optional() });

/** ContentBlock: only the kinds a coding agent reads from a prompt. */
export const acpContentBlockSchema = z.union([
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("resource_link"),
    uri: z.string(),
    name: z.string().optional(),
    mimeType: z.string().optional(),
  }),
  z.object({
    type: z.literal("resource"),
    resource: z.object({
      uri: z.string(),
      mimeType: z.string().optional(),
      text: z.string().optional(),
      blob: z.string().optional(),
    }),
  }),
  z.object({ type: z.enum(["image", "audio"]) }).passthrough(),
]);
export type AcpContentBlock = z.infer<typeof acpContentBlockSchema>;

export const acpSessionNewParamsSchema = z.object({
  cwd: z.string(),
  mcpServers: z.array(z.unknown()).optional().default([]),
});
export type AcpSessionNewParams = z.infer<typeof acpSessionNewParamsSchema>;

export interface AcpSessionModeState {
  currentModeId: string;
  availableModes: Array<{ id: string; name: string; description?: string }>;
}

export interface AcpSessionNewResult {
  sessionId: string;
  modes: AcpSessionModeState;
}

export const acpSessionPromptParamsSchema = z.object({
  sessionId: z.string(),
  // A plain string is accepted too, for simple clients and tests.
  prompt: z.union([z.string(), z.array(acpContentBlockSchema)]),
});
export type AcpSessionPromptParams = z.infer<typeof acpSessionPromptParamsSchema>;

export const acpStopReasonSchema = z.enum([
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
]);
export const acpSessionPromptResultSchema = z.object({ stopReason: acpStopReasonSchema });
export type AcpSessionPromptResult = z.infer<typeof acpSessionPromptResultSchema>;

export const acpSessionCancelParamsSchema = z.object({ sessionId: z.string() });
export type AcpSessionCancelParams = z.infer<typeof acpSessionCancelParamsSchema>;

export const ACP_MODES = ["plan", "ask", "auto-edit", "auto"] as const;
export const acpSessionSetModeParamsSchema = z
  .object({
    sessionId: z.string(),
    modeId: z.enum(ACP_MODES).optional(),
    // older Rylow clients sent "mode"
    mode: z.enum(ACP_MODES).optional(),
  })
  .refine((v) => v.modeId !== undefined || v.mode !== undefined, { message: "modeId is required" });
export type AcpSessionSetModeParams = z.infer<typeof acpSessionSetModeParamsSchema>;

export const acpSessionLoadParamsSchema = z.object({
  sessionId: z.string(),
  cwd: z.string().optional(),
  mcpServers: z.array(z.unknown()).optional(),
});
export type AcpSessionLoadParams = z.infer<typeof acpSessionLoadParamsSchema>;

/** session/update payload (the `update` field). */
export type AcpWireUpdate =
  | {
      sessionUpdate: "agent_message_chunk" | "agent_thought_chunk" | "user_message_chunk";
      content: { type: "text"; text: string };
    }
  | {
      sessionUpdate: "tool_call";
      toolCallId: string;
      title: string;
      kind: string;
      status: "pending" | "in_progress" | "completed" | "failed";
      rawInput?: unknown;
    }
  | {
      sessionUpdate: "tool_call_update";
      toolCallId: string;
      status?: "pending" | "in_progress" | "completed" | "failed";
      content?: Array<{ type: "content"; content: { type: "text"; text: string } }>;
      rawOutput?: unknown;
    }
  | {
      sessionUpdate: "plan";
      entries: Array<{ content: string; priority: "high" | "medium" | "low"; status: string }>;
    };

export interface AcpWireUpdateNotification {
  sessionId: string;
  update: AcpWireUpdate;
}

export type AcpPermissionOptionKind =
  | "allow_once"
  | "allow_always"
  | "reject_once"
  | "reject_always";

export interface AcpWireRequestPermissionParams {
  sessionId: string;
  toolCall: {
    toolCallId: string;
    title?: string;
    kind?: string;
    status?: string;
    rawInput?: unknown;
  };
  options: Array<{ optionId: string; name: string; kind: AcpPermissionOptionKind }>;
}

export const acpWireRequestPermissionResultSchema = z.object({
  outcome: z.union([
    z.object({ outcome: z.literal("cancelled") }),
    z.object({ outcome: z.literal("selected"), optionId: z.string() }),
  ]),
});

// --- Internal turn API (what a turn runner sees; the server maps it to the wire above) ---

export const acpRequestPermissionParamsSchema = z.object({
  sessionId: z.string(),
  toolCall: z.object({
    id: z.string(),
    name: z.string(),
    input: z.unknown(),
    risk: z.string().optional(),
    reason: z.string().optional(),
  }),
  options: z.array(z.enum(["approve_once", "approve_session", "reject"])),
});
export type AcpRequestPermissionParams = z.infer<typeof acpRequestPermissionParamsSchema>;

export interface AcpRequestPermissionResult {
  outcome: "approved" | "rejected";
  grantScope?: "once" | "session" | undefined;
}

export interface AcpUpdateNotification {
  sessionId: string;
  updateType:
    | "agent_message_delta"
    | "reasoning_delta"
    | "tool_call_started"
    | "tool_call_completed"
    | "tool_call_failed"
    | "plan_updated";
  delta?: { text: string };
  toolCall?: {
    id: string;
    name: string;
    kind?: string;
    input?: unknown;
    output?: unknown;
    error?: string;
  };
  plan?: unknown;
}
