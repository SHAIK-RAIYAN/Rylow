"use client";

import { type ElementType, Fragment, type ReactNode, useEffect, useRef } from "react";

/**
 * Marks its element `data-in` once it scrolls into view (once per page view). CSS in
 * globals.css does the motion: `.reveal` fades up 14px, `.reveal-words` rises word by word.
 * Hidden states apply only under html.js, so without script everything is simply visible.
 */
export function Reveal({
  as: Tag = "div",
  children,
  className = "",
  delay = 0,
  margin = "-12% 0px",
  id,
}: {
  as?: ElementType;
  children: ReactNode;
  className?: string;
  delay?: number;
  margin?: string;
  id?: string;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        el.dataset.in = "true";
        io.disconnect();
      },
      { rootMargin: margin },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [margin]);
  return (
    <Tag ref={ref} id={id} className={className} style={delay ? { "--reveal-delay": `${delay}ms` } : undefined}>
      {children}
    </Tag>
  );
}

/** Splits a line into word spans for `.reveal-words` (server-safe, no measuring). */
export function Words({ text, start = 0 }: { text: string; start?: number }) {
  const words = text.split(" ");
  return (
    <>
      {words.map((w, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: words are positional
        <Fragment key={i}>
          <span className="w" style={{ "--i": i + start } as React.CSSProperties}>
            {w}
          </span>
          {i < words.length - 1 ? " " : null}
        </Fragment>
      ))}
    </>
  );
}
