import { redactSecrets } from "@rylow/core";
import {
  defineToolContract,
  type RiskLevel,
  type ToolContract,
  type ToolExecutionResult,
} from "@rylow/protocol";
import picomatch from "picomatch";
import { z } from "zod";
import { truncateUtf8, wrapUntrusted } from "../untrusted.js";
import { normalizeMcpSchema } from "./schema.js";
import type { McpCallResult, McpConnection, McpStdioConfig, McpToolDef } from "./types.js";

/**
 * Sanitizes server name per MCP.md §5:
 * "Server names are restricted to [a-z0-9-]{1,32}"
 */
export function sanitizeServerName(name: string): string {
  const sanitized = name
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return sanitized || "server";
}

/**
 * Sanitizes tool name per MCP.md §5:
 * "tool names are sanitized to [a-zA-Z0-9_-]"
 */
export function sanitizeToolName(name: string): string {
  const sanitized = name.replace(/[^a-zA-Z0-9_-]/g, "_");
  return sanitized || "tool";
}

/**
 * Formats a bridged MCP tool name:
 * "mcp__<server>__<tool>" capped to 64 characters.
 */
export function formatMcpToolName(server: string, tool: string): string {
  const cleanServer = sanitizeServerName(server);
  const cleanTool = sanitizeToolName(tool);
  const prefix = `mcp__${cleanServer}__`;
  const maxToolLen = Math.max(1, 64 - prefix.length);
  return `${prefix}${cleanTool.slice(0, maxToolLen)}`;
}

/**
 * Parses a bridged MCP tool name back into server and tool names.
 */
export function parseMcpToolName(
  bridgedName: string,
): { server: string; tool: string } | undefined {
  if (!bridgedName.startsWith("mcp__")) {
    return undefined;
  }
  const parts = bridgedName.slice(5).split("__");
  if (parts.length < 2) {
    return undefined;
  }
  const server = parts[0];
  if (!server) {
    return undefined;
  }
  const tool = parts.slice(1).join("__");
  return { server, tool };
}

/**
 * Checks if a tool is permitted by the server's allow/deny globs.
 */
export function isToolAllowed(
  toolName: string,
  filter?: { allow?: string[] | undefined; deny?: string[] | undefined } | undefined,
): boolean {
  if (!filter) return true;

  if (filter.deny && filter.deny.length > 0) {
    const isDenied = picomatch(filter.deny);
    if (isDenied(toolName)) {
      return false;
    }
  }

  if (filter.allow && filter.allow.length > 0) {
    const isAllowed = picomatch(filter.allow);
    return isAllowed(toolName);
  }

  return true;
}

export const mcpBridgeOutputSchema = z.object({
  content: z.string(),
  isError: z.boolean().optional(),
});
export type McpBridgeOutput = z.infer<typeof mcpBridgeOutputSchema>;

export interface BridgeMcpToolOptions {
  serverName: string;
  toolDef: McpToolDef;
  connection: McpConnection;
  config?: McpStdioConfig | undefined;
  maxOutputBytes?: number | undefined; // Default 100,000 bytes
  /** Risk for this tool; defaults to R2 (MCP.md §5.3). */
  risk?: RiskLevel | undefined;
  /** Exact bridged name to use (the manager passes a collision-free one). */
  bridgedName?: string | undefined;
}

/**
 * Wraps raw tool output text in an untrusted boundary, size-capped and secret-redacted.
 * Normative reference: MCP.md §5.4
 */
export function wrapMcpOutput(
  server: string,
  tool: string,
  rawText: string,
  maxOutputBytes = 100000,
): string {
  // Redact first (a secret cut in half would slip past the patterns), then cap, then escape.
  const redacted = redactSecrets(rawText);
  const { text, truncated } = truncateUtf8(redacted, maxOutputBytes);
  const body = truncated ? `${text}\n... [Output truncated after ${maxOutputBytes} bytes]` : text;
  return wrapUntrusted(`mcp:${server}/${tool}`, body);
}

/**
 * Creates a dynamic ToolContract bridging an MCP tool into the Rylow agent loop.
 */
export function createBridgedMcpToolContract(
  options: BridgeMcpToolOptions,
): ToolContract<Record<string, unknown>, McpBridgeOutput> {
  const { serverName, toolDef } = options;
  const bridgedName = options.bridgedName ?? formatMcpToolName(serverName, toolDef.name);

  // Description is length-capped to 1,024 chars per MCP.md §5.4
  const rawDesc = toolDef.description ?? `MCP tool ${toolDef.name} from server ${serverName}`;
  const description = rawDesc.length > 1024 ? `${rawDesc.slice(0, 1021)}...` : rawDesc;

  return defineToolContract({
    name: bridgedName,
    description,
    // Permissive on purpose: the server validates the details.
    inputSchema: z.record(z.string(), z.unknown()),
    // The model sees the server's own schema, not the permissive record above.
    jsonSchema: normalizeMcpSchema(toolDef.inputSchema),
    outputSchema: mcpBridgeOutputSchema,
    risk: options.risk ?? "R2", // MCP tools default to R2 per MCP.md §5.3
    concurrencySafe: false,
  });
}

/**
 * Executes a bridged MCP tool call against the backing connection.
 */
export async function executeBridgedMcpTool(
  options: BridgeMcpToolOptions,
  input: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<ToolExecutionResult<McpBridgeOutput>> {
  const { serverName, toolDef, connection } = options;
  const maxBytes = options.maxOutputBytes ?? 100000;

  try {
    const res: McpCallResult = await connection.callTool(toolDef.name, input, signal, {
      idempotent: toolDef.annotations?.readOnlyHint === true,
    });

    // Combine text representations from content items
    const textParts = res.content
      .map((c) => {
        if (c.type === "text") return c.text ?? "";
        if (c.type === "resource") return `[Resource: ${c.uri ?? ""}]\n${c.text ?? ""}`;
        if (c.type === "image") return `[Image: ${c.mimeType ?? "unknown"}]`;
        return "";
      })
      .filter(Boolean);

    const fullRaw = textParts.join("\n");
    const wrapped = wrapMcpOutput(serverName, toolDef.name, fullRaw, maxBytes);

    if (res.isError) {
      return {
        ok: false,
        error: wrapped,
        code: "TOOL_ERROR",
        data: { content: wrapped, isError: true },
      };
    }

    return {
      ok: true,
      data: { content: wrapped, isError: false },
    };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    const wrapped = wrapMcpOutput(serverName, toolDef.name, `Error: ${errorMsg}`, maxBytes);
    return {
      ok: false,
      error: wrapped,
      code: "TOOL_ERROR",
      data: { content: wrapped, isError: true },
    };
  }
}
