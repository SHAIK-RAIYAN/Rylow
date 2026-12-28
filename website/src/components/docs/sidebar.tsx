"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { IconMenu } from "@/components/icons";
import { DOC_GROUPS, DOCS, docHref } from "@/data/docs";

function Links({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Docs" className="flex flex-col gap-7">
      {DOC_GROUPS.map((group) => (
        <div key={group}>
          <p className="px-3 text-[12.5px] font-medium text-ink-3">{group}</p>
          <ul className="mt-2 flex flex-col">
            {DOCS.filter((d) => d.group === group).map((d) => {
              const href = docHref(d.slug);
              const active = pathname === href || pathname === href.slice(0, -1);
              return (
                <li key={d.slug} className="relative">
                  {active && (
                    <motion.span
                      layoutId="docs-active"
                      className="absolute inset-0 rounded-lg bg-bg-hover"
                      transition={{ type: "spring", duration: 0.35, bounce: 0.12 }}
                    />
                  )}
                  <Link
                    href={href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={`relative block rounded-lg px-3 py-[7px] text-[14px] transition-colors duration-150 ${
                      active ? "font-medium text-ink" : "text-ink-2 hover:text-ink"
                    }`}
                  >
                    {d.title}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/**
 * Docs navigation. Desktop: a sticky column that scrolls on its own (thin scrollbar,
 * data-lenis-prevent so smooth scroll leaves it alone), with the active page marked by one
 * shared highlight that slides between links. Mobile: a "Menu" bar that opens the same list.
 */
export function DocsSidebar() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const current = DOCS.find((d) => pathname.startsWith(docHref(d.slug).slice(0, -1)));

  // biome-ignore lint/correctness/useExhaustiveDependencies: close the sheet whenever the page changes
  useEffect(() => setOpen(false), [pathname]);

  return (
    <>
      <aside className="sticky top-[72px] hidden h-[calc(100dvh-88px)] overflow-y-auto overscroll-contain pr-2 pb-10 md:block docs-scroll" data-lenis-prevent>
        <Links />
      </aside>

      <div className="sticky top-[60px] z-20 -mx-4 border-b border-line bg-bg/90 px-4 backdrop-blur md:hidden">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="flex h-11 w-full items-center gap-2 text-[14px] text-ink"
        >
          <IconMenu size={16} open={open} />
          <span className="text-ink-3">Docs</span>
          {current && <span className="truncate">{current.title}</span>}
        </button>
        <AnimatePresence initial={false}>
          {open && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.25, ease: [0.23, 1, 0.32, 1] }}
              className="overflow-hidden"
            >
              <div className="max-h-[70dvh] overflow-y-auto pt-2 pb-6" data-lenis-prevent>
                <Links onNavigate={() => setOpen(false)} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </>
  );
}
