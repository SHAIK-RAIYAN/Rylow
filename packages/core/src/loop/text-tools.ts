import type { ToolSpec } from "@rylow/ai";
import type { ContentBlock, Message } from "@rylow/protocol";

export interface TextToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** Set when the call was found but its JSON could not be read. */
  invalid?: string | undefined;
}

/** Prompt text that teaches a model without native tool calling how to call tools. */
export function describeTextTools(specs: ToolSpec[]): string {
  const lines = specs.map((t) => {
    const props = (t.inputSchema as { properties?: Record<string, { type?: unknown }> }).properties;
    const required = new Set((t.inputSchema as { required?: string[] }).required ?? []);
    const args = Object.entries(props ?? {})
      .map(([k, v]) => `${k}${required.has(k) ? "" : "?"}: ${String(v?.type ?? "any")}`)
      .join(", ");
    return `- ${t.name}(${args}): ${t.description.split("\n")[0]?.slice(0, 160) ?? ""}`;
  });
  return [
    "# Tools",
    "You can call tools. To call one, write exactly this and then stop:",
    '<tool_call>{"name": "tool_name", "arguments": {"arg": "value"}}</tool_call>',
    "Call one tool at a time. The result comes back in the next message as <tool_result>. When the task is done, answer in plain text with no tool_call.",
    "Available tools:",
    ...lines,
  ].join("\n");
}

const TAG_RE = /<tool_call(?:\s+name="([^"]+)")?\s*>([\s\S]*?)(?:<\/tool_call>|$)/gi;
const FENCE_RE = /```(?:json|tool_call)?\s*\n([\s\S]*?)\n```/gi;

function pick(o: Record<string, unknown>): unknown {
  return o.arguments ?? o.args ?? o.input ?? o.parameters;
}

function toCall(
  value: unknown,
  forcedName: string | undefined,
  id: string,
): TextToolCall | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const o = value as Record<string, unknown>;
  const named =
    typeof o.name === "string" ? o.name : typeof o.tool === "string" ? o.tool : undefined;
  const name = forcedName ?? named;
  if (!name) return undefined;
  let args: unknown = forcedName ? (pick(o) ?? o) : (pick(o) ?? {});
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return { id, name, args: {}, invalid: "arguments is a string that is not JSON" };
    }
  }
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    return { id, name, args: {}, invalid: "arguments must be a JSON object" };
  }
  return { id, name, args: args as Record<string, unknown> };
}

/**
 * Finds tool calls in plain model text: <tool_call>{json}</tool_call> (also unclosed at the
 * end of the text) and fenced JSON objects that name a known tool. Returns the text with
 * the calls removed. It works on the full text, so how the stream was chunked does not matter.
 */
export function parseTextToolCalls(
  text: string,
  isKnownTool: (name: string) => boolean,
  idPrefix = "tc",
): { text: string; calls: TextToolCall[] } {
  const calls: TextToolCall[] = [];
  let rest = text;
  let n = 0;
  const nextId = () => `${idPrefix}_${n++}`;

  rest = rest.replace(TAG_RE, (_m, nameAttr: string | undefined, body: string) => {
    const id = nextId();
    try {
      const call = toCall(JSON.parse(body.trim()), nameAttr, id);
      calls.push(
        call ?? { id, name: nameAttr ?? "unknown", args: {}, invalid: "missing tool name" },
      );
    } catch (err) {
      calls.push({
        id,
        name: nameAttr ?? "unknown",
        args: {},
        invalid: (err instanceof Error ? err.message : String(err)).slice(0, 100),
      });
    }
    return "";
  });

  if (calls.length === 0) {
    rest = rest.replace(FENCE_RE, (m, body: string) => {
      try {
        const call = toCall(JSON.parse(body.trim()), undefined, nextId());
        if (call && isKnownTool(call.name)) {
          calls.push(call);
          return "";
        }
      } catch {
        // not a tool call: keep the code block
      }
      return m;
    });
  }
  return { text: rest.trim(), calls };
}

/** History for a model without tool support: calls and results become plain text. */
export function textifyMessages(messages: Message[]): Message[] {
  return messages.map((m) => {
    if (!m.content.some((b) => b.type === "tool_call" || b.type === "tool_result")) return m;
    const content: ContentBlock[] = m.content.map((b) => {
      if (b.type === "tool_call") {
        return {
          type: "text",
          text: `<tool_call>${JSON.stringify({ name: b.name, arguments: b.args })}</tool_call>`,
        };
      }
      if (b.type === "tool_result") {
        const body = typeof b.content === "string" ? b.content : JSON.stringify(b.content);
        return { type: "text", text: `<tool_result name="${b.name}">\n${body}\n</tool_result>` };
      }
      return b;
    });
    return { ...m, role: m.role === "tool" ? "user" : m.role, content };
  });
}
