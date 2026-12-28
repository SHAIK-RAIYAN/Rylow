"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";

const fmt = (n: number) => n.toLocaleString("en-US");

/**
 * transitions.dev 36 "number subtle change": only the digits that changed cross-fade in place,
 * rising when the value grows and falling when it shrinks. Tabular figures, so nothing shifts.
 */
export function SubtleNumber({ value, className = "" }: { value: number; className?: string }) {
  const prev = useRef(value);
  const ref = useRef<HTMLSpanElement>(null);
  const [parts, setParts] = useState<ReactNode[]>(() => [fmt(value)]);

  useEffect(() => {
    const before = prev.current;
    if (before === value) return;
    const a = fmt(before);
    const b = fmt(value);
    const same = a.length === b.length;
    const next: ReactNode[] = [...b].map((ch, i) => {
      if (same && a[i] === ch) return ch;
      return (
        // biome-ignore lint/suspicious/noArrayIndexKey: digit slots are positional
        <span key={`${i}-${ch}`} className="t-subtle-slot">
          {same && (
            <span className="t-subtle-old" aria-hidden="true">
              {a[i]}
            </span>
          )}
          <span className="t-subtle-new">{ch}</span>
        </span>
      );
    });
    const el = ref.current;
    el?.style.setProperty("--subtle-dir", value >= before ? "1" : "-1");
    el?.classList.remove("is-animating");
    setParts(next);
    prev.current = value;
    requestAnimationFrame(() => {
      if (el) {
        void el.offsetHeight;
        el.classList.add("is-animating");
      }
    });
  }, [value]);

  return (
    <span className={className}>
      <span className="sr-only">{fmt(value)}</span>
      <span ref={ref} className="t-subtle-number" aria-hidden="true">
        {parts}
      </span>
    </span>
  );
}
