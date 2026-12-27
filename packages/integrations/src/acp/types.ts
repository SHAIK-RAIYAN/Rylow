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

// --- ACP Schemas & Types ---

export const acpClientInfoSchema = z.object({
  name: z.string(),
  version: z.string().optional(),
});
export type AcpClientInfo = z.infer<typeof acpClientInfoSchema>;

export const acpInitializeParamsSchema = z.object({
  protocolVersion: z.number().optional().default(1),
  clientInfo: acpClientInfoSchema.optional(),
  clientCapabilities: z
    .object({
      fs: z.boolean().optional(),
      terminal: z.boolean().optional(),
    })
    .optional(),
});
export type AcpInitializeParams = z.infer<typeof acpInitializeParamsSchema>;

export const acpInitializeResultSchema = z.object({
  protocolVersion: z.literal(1),
  agentInfo: z.object({
    name: z.string(),
    version: z.string(),
  }),
  agentCapabilities: z.object({
    loadSession: z.boolean(),
    promptCapabilities: z.object({
      image: z.boolean(),
      embeddedContext: z.boolean(),
    }),
  }),
  authMethods: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      description: z.string(),
    }),
  ),
});
export type AcpInitializeResult = z.infer<typeof acpInitializeResultSchema>;

export const acpSessionNewParamsSchema = z.object({
  cwd: z.string(),
  mcpServers: z.array(z.unknown()).optional(),
});
export type AcpSessionNewParams = z.infer<typeof acpSessionNewParamsSchema>;

export const acpSessionNewResultSchema = z.object({
  sessionId: z.string(),
});
export type AcpSessionNewResult = z.infer<typeof acpSessionNewResultSchema>;

export const acpSessionPromptParamsSchema = z.object({
  sessionId: z.string(),
  prompt: z.union([
    z.string(),
    z.object({
      content: z.array(
        z.object({
          type: z.string(),
          text: z.string().optional(),
        }),
      ),
    }),
  ]),
});
export type AcpSessionPromptParams = z.infer<typeof acpSessionPromptParamsSchema>;

export const acpSessionPromptResultSchema = z.object({
  stopReason: z.enum(["end_turn", "cancelled", "max_tokens", "refusal"]),
});
export type AcpSessionPromptResult = z.infer<typeof acpSessionPromptResultSchema>;

export const acpSessionCancelParamsSchema = z.object({
  sessionId: z.string(),
});
export type AcpSessionCancelParams = z.infer<typeof acpSessionCancelParamsSchema>;

export const acpSessionSetModeParamsSchema = z.object({
  sessionId: z.string(),
  mode: z.enum(["plan", "ask", "auto-edit", "auto"]),
});
export type AcpSessionSetModeParams = z.infer<typeof acpSessionSetModeParamsSchema>;

export const acpSessionLoadParamsSchema = z.object({
  sessionId: z.string(),
});
export type AcpSessionLoadParams = z.infer<typeof acpSessionLoadParamsSchema>;

export const acpSessionLoadResultSchema = z.object({
  sessionId: z.string(),
  replayed: z.number(),
});
export type AcpSessionLoadResult = z.infer<typeof acpSessionLoadResultSchema>;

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

export const acpRequestPermissionResultSchema = z.object({
  outcome: z.enum(["approved", "rejected"]),
  grantScope: z.enum(["once", "session"]).optional(),
});
export type AcpRequestPermissionResult = z.infer<typeof acpRequestPermissionResultSchema>;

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
