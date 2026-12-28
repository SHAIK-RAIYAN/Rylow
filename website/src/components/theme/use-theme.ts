"use client";

import { useCallback, useSyncExternalStore } from "react";

export type Theme = "light" | "dark";

const listeners = new Set<() => void>();

function current(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Follow the OS while the visitor has not chosen a theme.
  const media = matchMedia("(prefers-color-scheme: dark)");
  const onMedia = () => {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem("theme");
    } catch {}
    if (stored === "light" || stored === "dark") return;
    apply(media.matches ? "dark" : "light");
  };
  media.addEventListener("change", onMedia);
  return () => {
    listeners.delete(listener);
    media.removeEventListener("change", onMedia);
  };
}

/** Sets the theme with transitions suppressed for one frame, so every colour flips at once. */
function apply(theme: Theme) {
  const root = document.documentElement;
  root.classList.add("theme-switching");
  root.dataset.theme = theme;
  // Force a style flush, then restore transitions after the next frame.
  void root.offsetHeight;
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove("theme-switching")));
  for (const l of listeners) l();
}

/**
 * A chosen switch fades: the whole page cross-fades over about a second (View Transitions API).
 * Without the API the colours themselves transition for a second; reduced motion switches at once.
 */
function fadeTo(theme: Theme) {
  const root = document.documentElement;
  const doc = document as Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return apply(theme);
  if (typeof doc.startViewTransition === "function") {
    root.classList.add("theme-vt");
    const vt = doc.startViewTransition(() => apply(theme));
    vt.finished.finally(() => root.classList.remove("theme-vt"));
    return;
  }
  root.classList.add("theme-fade");
  root.dataset.theme = theme;
  for (const l of listeners) l();
  window.setTimeout(() => root.classList.remove("theme-fade"), 1100);
}

export function useTheme() {
  const theme = useSyncExternalStore(subscribe, current, () => "dark" as Theme);
  const setTheme = useCallback((next: Theme) => {
    try {
      localStorage.setItem("theme", next);
    } catch {}
    fadeTo(next);
  }, []);
  const toggle = useCallback(() => setTheme(current() === "dark" ? "light" : "dark"), [setTheme]);
  return { theme, setTheme, toggle };
}
