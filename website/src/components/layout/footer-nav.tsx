"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { useRef, useState } from "react";
import { Words } from "@/components/motion/reveal";

export type FooterColumn = { title: string; links: { label: string; href: string; external?: boolean }[] };

/**
 * The footer's link columns. A small violet dot sits beside the link under the pointer (or focus)
 * and glides to the next one, across columns too: one shared element, so it travels instead of
 * blinking. Words take part in the footer's word-by-word reveal (`start` keeps the stagger going).
 */
export function FooterNav({ columns, start, className = "" }: { columns: FooterColumn[]; start: number; className?: string }) {
  const [on, setOn] = useState<string | null>(null);
  // The dot belongs to the whole group: it glides between links and columns, and only leaves
  // a moment after the pointer (or focus) has left every link.
  const leave = useRef(0);
  const hold = (key: string) => {
    clearTimeout(leave.current);
    setOn(key);
  };
  const release = () => {
    clearTimeout(leave.current);
    leave.current = window.setTimeout(() => setOn(null), 600);
  };
  const reduce = useReducedMotion();
  let i = start;
  return (
    <div className={className} onPointerLeave={release}>
      {columns.map((c) => {
        const title = i;
        i += c.title.split(" ").length;
        return (
          <nav key={c.title} aria-label={c.title}>
            <p className="text-[13px] font-medium text-ink">
              <Words text={c.title} start={title} />
            </p>
            <ul className="mt-3 flex flex-col gap-2">
              {c.links.map((l) => {
                const at = i;
                i += l.label.split(" ").length;
                const key = `${c.title}/${l.label}`;
                const props = {
                  className: "footer-link relative inline-flex items-center text-[13.5px] text-ink-3 transition-colors duration-200 hover:text-ink focus-visible:text-ink",
                  onPointerEnter: () => hold(key),
                  onFocus: () => hold(key),
                  onBlur: release,
                };
                const inner = (
                  <>
                    <AnimatePresence>
                      {on === key && (
                        <motion.span
                          layoutId="footer-dot"
                          aria-hidden="true"
                          className="absolute top-1/2 -left-3.5 size-1.5 -translate-y-1/2 rounded-full bg-violet"
                          initial={{ opacity: 0, scale: 0.4 }}
                          animate={{ opacity: 1, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.4, transition: { duration: 0.15 } }}
                          transition={reduce ? { duration: 0 } : { type: "spring", duration: 0.45, bounce: 0.25 }}
                        />
                      )}
                    </AnimatePresence>
                    <span>
                      <Words text={l.label} start={at} />
                    </span>
                  </>
                );
                return (
                  <li key={l.label}>
                    {l.external ? (
                      <a href={l.href} target="_blank" rel="noreferrer" {...props}>
                        {inner}
                      </a>
                    ) : (
                      <Link href={l.href} {...props}>
                        {inner}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </nav>
        );
      })}
    </div>
  );
}
