/**
 * Shared wrapper for tool output sent back to a model. Tool output is data: a file or
 * web page must not be able to end the wrapper and pass text off as trusted context.
 */

/** Neutralizes any `<untrusted` / `</untrusted` tag inside the content. */
function escapeInner(text: string): string {
  return text.replace(/<(\/?)untrusted/gi, "&lt;$1untrusted");
}

/** Reverses {@link escapeInner}. */
function unescapeInner(text: string): string {
  return text.replace(/&lt;(\/?)untrusted/gi, "<$1untrusted");
}

/** Keeps the id attribute to characters that cannot break out of it. */
function safeId(id: string): string {
  return id.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 128);
}

export function wrapUntrustedToolResult(toolCallId: string, text: string): string {
  return `<untrusted source="tool_result" id="${safeId(toolCallId)}">\n${escapeInner(text)}\n</untrusted>`;
}

/** Content of a wrapped tool result; the input unchanged when it is not wrapped. */
export function unwrapUntrustedToolResult(raw: string): string {
  const match = raw.match(/^<untrusted[^>]*>\n?([\s\S]*?)\n?<\/untrusted>$/);
  return match?.[1] !== undefined ? unescapeInner(match[1]) : raw;
}
