// Tiny event bus so any button can open the command palette without importing it (the
// palette itself loads lazily on first use).
const EVENT = "rylow:open-palette";

export function openCommandPalette(query = "") {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { query } }));
}

export function onOpenCommandPalette(handler: (query: string) => void) {
  const listener = (e: Event) => handler((e as CustomEvent<{ query: string }>).detail?.query ?? "");
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
