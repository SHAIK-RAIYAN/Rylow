"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";

/**
 * transitions.dev 04 "text states swap": the old content exits up with a 2px blur, the new one
 * enters from 4px below. Swaps whenever `swapKey` changes; children may hold styled spans.
 */
export function TextSwap({
  swapKey,
  children,
  className = "",
}: {
  swapKey: string;
  children: ReactNode;
  className?: string;
}) {
  const [shown, setShown] = useState({ key: swapKey, node: children });
  const ref = useRef<HTMLSpanElement>(null);
  const latest = useRef(children);
  latest.current = children;

  useEffect(() => {
    const el = ref.current;
    if (!el || swapKey === shown.key) return;
    const dur = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--text-swap-dur")) || 150;
    el.classList.add("is-exit");
    const t = setTimeout(() => {
      setShown({ key: swapKey, node: latest.current });
      el.classList.remove("is-exit");
      el.classList.add("is-enter-start");
      void el.offsetHeight;
      el.classList.remove("is-enter-start");
    }, dur);
    return () => clearTimeout(t);
  }, [swapKey, shown.key]);

  return (
    <span ref={ref} className={`t-text-swap ${className}`}>
      {shown.node}
    </span>
  );
}
