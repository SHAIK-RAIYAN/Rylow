/**
 * Untrusted-content wrapper shared by MCP and web tools.
 * Server or page text can never close the boundary: every `<untrusted` or
 * `</untrusted` sequence (any case, any spacing) gets a zero-width space after
 * the `<`, so it no longer matches a tag but still reads the same.
 */
const BOUNDARY_RE = /<(\s*\/?\s*)untrusted/gi;

export function escapeUntrustedText(text: string): string {
  return text.replace(BOUNDARY_RE, "<\u200B$1untrusted");
}

/** Keeps a label safe inside a double-quoted attribute. */
export function sanitizeUntrustedSource(source: string): string {
  return source.replace(/[^A-Za-z0-9_:/.@+-]/g, "_").slice(0, 120);
}

export function wrapUntrusted(source: string, text: string): string {
  return `<untrusted source="${sanitizeUntrustedSource(source)}">\n${escapeUntrustedText(text)}\n</untrusted>`;
}

/** Cuts text to at most maxBytes of UTF-8 without leaving a broken character. */
export function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return { text, truncated: false };
  const cut = Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8");
  return { text: cut.replace(/\uFFFD+$/, ""), truncated: true };
}

/** What the model sees from an integration tool: the wrapped, redacted text only. */
export function contentOnly(data: { content: string }): { content: string } {
  return { content: data.content };
}

/** Same, plus the ids a follow-up call needs (these come from the service, not from free text). */
export function withIds(data: { content: string }): Record<string, unknown> {
  const d = data as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = { content: data.content };
  for (const k of ["number", "url", "id", "state", "target"]) {
    const v = d[k];
    if (typeof v === "string" || typeof v === "number") out[k] = v;
  }
  return out;
}
