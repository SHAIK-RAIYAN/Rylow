/**
 * Untrusted-content wrapper shared by MCP and web tools. The escaping rules live in one place
 * (@rylow/sandbox, re-exported by core): server or page text can never close the boundary.
 * Callers redact and cap first, so this only wraps.
 */
import { escapeUntrustedText, sanitizeUntrustedSource, truncateUtf8 } from "@rylow/core";

export { escapeUntrustedText, sanitizeUntrustedSource, truncateUtf8 };

export function wrapUntrusted(source: string, text: string): string {
  return `<untrusted source="${sanitizeUntrustedSource(source)}">
${escapeUntrustedText(text)}
</untrusted>`;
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
