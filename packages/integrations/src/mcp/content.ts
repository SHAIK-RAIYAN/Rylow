import type { McpCallResult, McpResourceContent, McpToolDef } from "./types.js";

type ContentItem = McpCallResult["content"][number];

/**
 * Normalizes one MCP tool-result content block into Rylow's flat shape.
 * - resource: `{type:"resource", resource:{uri, text|blob}}` (the flat legacy
 *   `{uri, text}` form is still accepted); a blob becomes a placeholder.
 * - resource_link: one text line with the link.
 * - audio: a placeholder line (audio is never forwarded to the model).
 * Returns undefined for unknown block types.
 */
export function parseMcpContentItem(item: unknown): ContentItem | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  const typed = item as Record<string, unknown>;
  switch (typed.type) {
    case "text":
      return typeof typed.text === "string" ? { type: "text", text: typed.text } : undefined;
    case "image":
      return {
        type: "image",
        data: typeof typed.data === "string" ? typed.data : undefined,
        mimeType: typeof typed.mimeType === "string" ? typed.mimeType : undefined,
      };
    case "resource": {
      const nested =
        typeof typed.resource === "object" && typed.resource !== null
          ? (typed.resource as Record<string, unknown>)
          : typed;
      const uri = typeof nested.uri === "string" ? nested.uri : undefined;
      const mime = typeof nested.mimeType === "string" ? nested.mimeType : undefined;
      if (typeof nested.text === "string") return { type: "resource", uri, text: nested.text };
      if (typeof nested.blob === "string") {
        return {
          type: "resource",
          uri,
          text: `[Binary resource${mime ? ` (${mime})` : ""}, ${nested.blob.length} base64 chars omitted]`,
        };
      }
      return { type: "resource", uri, text: "" };
    }
    case "resource_link": {
      const uri = typeof typed.uri === "string" ? typed.uri : "";
      const name = typeof typed.name === "string" ? typed.name : "";
      return { type: "text", text: `[Resource link: ${[name, uri].filter(Boolean).join(" ")}]` };
    }
    case "audio": {
      const mime = typeof typed.mimeType === "string" ? typed.mimeType : "unknown";
      return { type: "text", text: `[Audio: ${mime}]` };
    }
    default:
      return undefined;
  }
}

/** Parses a tools/call `content` array, dropping blocks of unknown type. */
export function parseMcpContent(items: unknown): McpCallResult["content"] {
  if (!Array.isArray(items)) return [];
  const out: McpCallResult["content"] = [];
  for (const item of items) {
    const parsed = parseMcpContentItem(item);
    if (parsed) out.push(parsed);
  }
  return out;
}

/** Turns resources/read contents into text; binary blobs are reported, not returned. */
export function toResourceContents(contents: unknown[] | undefined): McpResourceContent[] {
  const out: McpResourceContent[] = [];
  for (const item of contents ?? []) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as { uri?: unknown; mimeType?: unknown; text?: unknown; blob?: unknown };
    const uri = typeof r.uri === "string" ? r.uri : "";
    const mimeType = typeof r.mimeType === "string" ? r.mimeType : undefined;
    if (typeof r.text === "string") out.push({ uri, mimeType, text: r.text });
    else if (typeof r.blob === "string") out.push({ uri, mimeType, text: "", binary: true });
  }
  return out;
}

/** Maps an SDK tools/list result to the tool shape the manager and bridge use. */
export function toToolDefs(
  tools: Array<{
    name: string;
    description?: string | undefined;
    inputSchema?: unknown;
    annotations?: unknown;
  }>,
): McpToolDef[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: "object" },
    annotations: t.annotations as McpToolDef["annotations"],
  }));
}
