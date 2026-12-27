/**
 * Marker for the per-turn "volatile" context block (task ledger, repo map, date, git branch).
 * The core appends it as the LAST text block of the request, after everything that is stable
 * between turns. Provider codecs that place cache breakpoints (Anthropic) must put them on the
 * last block that does NOT start with this tag, so the cached prefix survives a changing tail.
 */
export const VOLATILE_CONTEXT_OPEN = "<rylow_context>";
export const VOLATILE_CONTEXT_CLOSE = "</rylow_context>";

/** True for a text block that carries the volatile per-turn context. */
export function isVolatileContextText(text: string): boolean {
  return text.startsWith(VOLATILE_CONTEXT_OPEN);
}
