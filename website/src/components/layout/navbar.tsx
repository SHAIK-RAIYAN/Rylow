"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Logo } from "@/components/brand/logo";
import { IconArrowUpRight, IconGitHub, IconMenu, IconSearch } from "@/components/icons";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { site } from "@/lib/site";
import { openCommandPalette } from "@/components/palette/palette-bus";

const links = [
  { href: "/docs", label: "Docs" },
  { href: "/about", label: "About" },
];

export function Navbar() {
  const pathname = usePathname() ?? "/";
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [mac, setMac] = useState(true);
  const sentinel = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();

  // Glass and hairline once the page has scrolled past the top. An observer, not a scroll
  // listener: nothing reads layout while scrolling.
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setScrolled(!entry.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform)), []);
  useEffect(() => setMenuOpen(false), [pathname]);

  const active = (href: string) => pathname === href || pathname.startsWith(`${href}/`);

  return (
    <>
      <div ref={sentinel} aria-hidden="true" className="absolute top-0 h-2 w-full" />
      <header
        className="sticky top-0 z-40 transition-[background-color,box-shadow,backdrop-filter] duration-300"
        style={{
          backgroundColor: scrolled || menuOpen ? "color-mix(in oklab, var(--bg) 72%, transparent)" : "transparent",
          backdropFilter: scrolled || menuOpen ? "saturate(1.6) blur(14px)" : "none",
          WebkitBackdropFilter: scrolled || menuOpen ? "saturate(1.6) blur(14px)" : "none",
          boxShadow: scrolled ? "0 1px 0 var(--line)" : "0 1px 0 transparent",
        }}
      >
        <nav className="container-page flex h-14 items-center gap-2" aria-label="Main">
          <Link href="/" className="nav-in pressable -ml-1 mr-auto rounded-lg px-1 py-1 text-ink" aria-label="Rylow home" style={{ "--d": "0ms" } as React.CSSProperties}>
            <Logo />
          </Link>

          <ul className="hidden items-center gap-0.5 sm:flex">
            {links.map((l, i) => (
              <li key={l.href} className="nav-in relative" style={{ "--d": `${140 + i * 60}ms` } as React.CSSProperties}>
                <Link
                  href={l.href}
                  className={`relative block rounded-lg px-3 py-1.5 text-[14px] transition-colors duration-150 hover:text-ink ${active(l.href) ? "text-ink" : "text-ink-2"}`}
                  aria-current={active(l.href) ? "page" : undefined}
                >
                  {l.label}
                  {active(l.href) && (
                    <motion.span
                      layoutId="nav-active"
                      className="absolute inset-x-3 -bottom-px h-px bg-ink"
                      transition={reduce ? { duration: 0 } : { type: "spring", duration: 0.4, bounce: 0 }}
                    />
                  )}
                </Link>
              </li>
            ))}
            <li className="nav-in" style={{ "--d": "260ms" } as React.CSSProperties}>
              <a
                href={site.repo}
                target="_blank"
                rel="noreferrer"
                className="group flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[14px] text-ink-2 transition-colors duration-150 hover:text-ink"
              >
                <IconGitHub size={15} />
                GitHub
                <IconArrowUpRight size={12} className="text-ink-3" />
              </a>
            </li>
          </ul>

          <button
            type="button"
            onClick={() => openCommandPalette()}
            className="nav-in group pressable ml-1 hidden h-8 items-center gap-2 rounded-lg border border-line bg-bg-raised pl-2.5 pr-1.5 text-[13px] text-ink-3 transition-colors duration-150 hover:border-line-strong hover:text-ink-2 sm:flex"
            aria-label="Search the site"
            style={{ "--d": "380ms" } as React.CSSProperties}
          >
            <IconSearch size={14} />
            <span>Search</span>
            <kbd className="ml-3 rounded-[5px] border border-line px-1.5 py-px font-mono text-[11px] text-ink-3">
              {mac ? "⌘K" : "Ctrl K"}
            </kbd>
          </button>

          <span className="nav-in" style={{ "--d": "440ms" } as React.CSSProperties}>
            <ThemeToggle />
          </span>

          <button
            type="button"
            className="nav-in pressable grid size-8 place-items-center rounded-lg text-ink-2 hover:bg-bg-hover hover:text-ink sm:hidden"
            style={{ "--d": "500ms" } as React.CSSProperties}
            onClick={() => setMenuOpen((o) => !o)}
            aria-expanded={menuOpen}
            aria-controls="mobile-menu"
            aria-label={menuOpen ? "Close menu" : "Open menu"}
          >
            <IconMenu open={menuOpen} />
          </button>
        </nav>

        <AnimatePresence initial={false}>
          {menuOpen && (
            <motion.div
              id="mobile-menu"
              key="menu"
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: -8, filter: "blur(4px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6, filter: "blur(4px)", transition: { duration: 0.15 } }}
              transition={{ duration: 0.25, ease: [0.23, 1, 0.32, 1] }}
              className="container-page pb-4 sm:hidden"
            >
              <ul className="flex flex-col gap-1 border-t border-line pt-3 text-[15px]">
                {[...links, { href: site.repo, label: "GitHub" }].map((l) => (
                  <li key={l.href}>
                    <Link
                      href={l.href}
                      className={`block rounded-lg px-2 py-2.5 ${active(l.href) ? "text-ink" : "text-ink-2"}`}
                    >
                      {l.label}
                    </Link>
                  </li>
                ))}
                <li>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      openCommandPalette();
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2.5 text-ink-2"
                  >
                    <IconSearch size={15} /> Search
                  </button>
                </li>
              </ul>
            </motion.div>
          )}
        </AnimatePresence>
      </header>
    </>
  );
}
