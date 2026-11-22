import * as crypto from "node:crypto";
import type { McpServerConfig, McpToolDef } from "./types.js";

/**
 * Computes a deterministic SHA-256 hash of a server's configuration.
 * Only env keys (not values) are hashed to prevent secret leakage in hash.
 * Normative reference: MCP.md §5.1
 */
export function computeServerConfigHash(config: McpServerConfig): string {
  let canonicalPayload: Record<string, unknown>;

  if (config.type === "stdio") {
    const envKeys = config.env ? Object.keys(config.env).sort() : [];
    canonicalPayload = {
      type: "stdio",
      command: config.command,
      args: config.args ?? [],
      envKeys,
      cwd: config.cwd ?? "",
    };
  } else {
    canonicalPayload = {
      type: "http",
      url: config.url,
      authType: config.auth?.type ?? "none",
    };
  }

  const json = JSON.stringify(canonicalPayload);
  return crypto.createHash("sha256").update(json).digest("hex");
}

/**
 * Checks if a project-layer server has been approved by the user.
 */
export function isProjectServerApproved(
  projectId: string,
  config: McpServerConfig,
  approvedServers: Record<string, boolean> = {},
): boolean {
  const hash = computeServerConfigHash(config);
  const key = `${projectId}:${hash}`;
  return Boolean(approvedServers[key]);
}

/**
 * Formats human-readable server details for the approval prompt.
 */
export function formatServerApprovalPrompt(name: string, config: McpServerConfig): string {
  if (config.type === "stdio") {
    const args = (config.args ?? []).join(" ");
    const envKeys = config.env ? Object.keys(config.env).sort().join(", ") : "none";
    return [
      `MCP Server '${name}' (stdio):`,
      `  Command: ${config.command} ${args}`.trim(),
      `  Environment Keys: ${envKeys}`,
      `  Working Directory: ${config.cwd ?? "(workspace root)"}`,
    ].join("\n");
  }

  return [
    `MCP Server '${name}' (http):`,
    `  URL: ${config.url}`,
    `  Auth: ${config.auth?.type ?? "none"}`,
  ].join("\n");
}

/**
 * Computes a SHA-256 hash of a tool description for rug pull detection.
 * Normative reference: MCP.md §5.4
 */
export function computeToolDescriptionHash(toolDef: McpToolDef): string {
  const desc = toolDef.description ?? "";
  return crypto.createHash("sha256").update(desc).digest("hex");
}
