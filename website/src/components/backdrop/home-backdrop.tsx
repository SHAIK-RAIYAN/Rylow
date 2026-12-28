"use client";

import { useEffect, useState } from "react";
import { BACKDROPS, Backdrop, type BackdropVariant } from "./backdrop";

const KEY = "rylow:backdrop";
/** Until the owner picks one, the first is the default. */
const DEFAULT: BackdropVariant = "pixels";

/**
 * Picks the home background: ?bg=pixels|floor|contours, then the last choice in this browser,
 * then the default. In development a small switcher sits bottom-left so the three can be compared.
 */
export function HomeBackdrop() {
  const [variant, setVariant] = useState<BackdropVariant | null>(null);
  useEffect(() => {
    const ids = BACKDROPS.map((b) => b.id) as string[];
    const q = new URLSearchParams(window.location.search).get("bg");
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(KEY);
    } catch {}
    const pick = [q, saved].find((v): v is BackdropVariant => !!v && ids.includes(v));
    setVariant(pick ?? DEFAULT);
  }, []);
  const choose = (v: BackdropVariant) => {
    setVariant(v);
    try {
      localStorage.setItem(KEY, v);
    } catch {}
  };
  if (!variant) return null;
  return (
    <>
      <Backdrop variant={variant} />
      {process.env.NODE_ENV === "development" && (
        <div className="backdrop-switch" role="group" aria-label="Background">
          {BACKDROPS.map((b, i) => (
            <button key={b.id} type="button" aria-pressed={b.id === variant} onClick={() => choose(b.id)}>
              {i + 1} · {b.name}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
