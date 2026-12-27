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
    // Values are hashed (not stored), so a swapped value needs a new approval
    // without the hash exposing a secret.
    const env = config.env
      ? Object.keys(config.env)
          .sort()
          .map((k) => [k, sha256(String(config.env?.[k]))])
      : [];
    canonicalPayload = {
      type: "stdio",
      command: config.command,
      args: config.args ?? [],
      env,
      cwd: config.cwd ?? "",
    };
  } else {
    canonicalPayload = {
      type: "http",
      url: config.url,
      authType: config.auth?.type ?? "none",
      tokenEnv: config.auth?.tokenEnv ?? "",
      clientId: config.auth?.clientId ?? "",
      scope: config.auth?.scope ?? "",
    };
  }

  return sha256(JSON.stringify(canonicalPayload));
}

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/** JSON with sorted object keys, so equal schemas always hash equally. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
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
 * Hash of everything the model sees about a tool: description, input schema and
 * annotations. Used for rug pull detection (MCP.md §5.4).
 */
export function computeToolDescriptionHash(toolDef: McpToolDef): string {
  return sha256(
    stableStringify({
      description: toolDef.description ?? "",
      inputSchema: toolDef.inputSchema ?? {},
      annotations: toolDef.annotations ?? {},
    }),
  );
}
