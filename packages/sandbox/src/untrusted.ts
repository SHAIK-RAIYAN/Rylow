import { redactSecrets } from "./redact.js";

/**
 * Untrusted-content wrapper shared by web, MCP, GitHub and file tools. Content is redacted,
 * capped, and any `<untrusted` / `</untrusted` sequence (any case, any spacing) gets a
 * zero-width space after the `<`, so the text can never close the boundary but still reads
 * the same. Same semantics as packages/integrations/src/untrusted.ts (lane B7).
 */
const BOUNDARY_RE = /<(\s*\/?\s*)untrusted/gi;

export const DEFAULT_UNTRUSTED_MAX_BYTES = 200_000;

export function escapeUntrustedText(text: string): string {
  return text.replace(BOUNDARY_RE, "<\u200B$1untrusted");
}

/** Keeps a label safe inside a double-quoted attribute. */
export function sanitizeUntrustedSource(source: string): string {
  return source.replace(/[^A-Za-z0-9_:/.@+-]/g, "_").slice(0, 120);
}

/** Cuts text to at most maxBytes of UTF-8 without leaving a broken character. */
export function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return { text, truncated: false };
  const cut = Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8");
  return { text: cut.replace(/\uFFFD+$/, ""), truncated: true };
}

/** redact, then cap, then neutralize boundary sequences, then wrap. */
export function wrapUntrusted(source: string, text: string, opts?: { maxBytes?: number }): string {
  const capped = truncateUtf8(redactSecrets(text), opts?.maxBytes ?? DEFAULT_UNTRUSTED_MAX_BYTES);
  const note = capped.truncated ? "\n[content truncated]" : "";
  return `<untrusted source="${sanitizeUntrustedSource(source)}">\n${escapeUntrustedText(capped.text)}${note}\n</untrusted>`;
}
