"use client";

import { type KeyboardEvent, useCallback, useLayoutEffect, useRef } from "react";

/**
 * transitions.dev 16 "tabs sliding": JS writes the active tab's offsetLeft/offsetWidth onto the
 * pill and CSS owns the tween. First paint and resizes snap the pill with no transition.
 * Arrow keys move between tabs (roving tabindex), Home/End jump to the ends.
 */
export function Tabs<T extends string>({
  items,
  value,
  onChange,
  label,
  idPrefix,
}: {
  items: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  idPrefix: string;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);

  const moveTo = useCallback((animate: boolean) => {
    const tab = bar.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    const p = pill.current;
    if (!tab || !p) return;
    if (!animate) {
      const prev = p.style.transition;
      p.style.transition = "none";
      p.style.transform = `translateX(${tab.offsetLeft}px)`;
      p.style.width = `${tab.offsetWidth}px`;
      void p.offsetWidth;
      p.style.transition = prev;
    } else {
      p.style.transform = `translateX(${tab.offsetLeft}px)`;
      p.style.width = `${tab.offsetWidth}px`;
    }
  }, []);

  const first = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the value changes
  useLayoutEffect(() => {
    moveTo(!first.current);
    first.current = false;
  }, [value, moveTo]);

  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => moveTo(false));
    if (bar.current) ro.observe(bar.current);
    document.fonts?.ready.then(() => moveTo(false));
    return () => ro.disconnect();
  }, [moveTo]);

  const onKey = (e: KeyboardEvent) => {
    const i = items.findIndex((t) => t.id === value);
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % items.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onChange(items[next].id);
    bar.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };

  return (
    <div ref={bar} className="t-tabs" role="tablist" aria-label={label} onKeyDown={onKey}>
      <span ref={pill} className="t-tabs-pill" aria-hidden="true" />
      {items.map((t) => (
        <button
          key={t.id}
          id={`${idPrefix}-${t.id}`}
          type="button"
          role="tab"
          className="t-tab"
          aria-selected={t.id === value}
          tabIndex={t.id === value ? 0 : -1}
          onClick={() => onChange(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
