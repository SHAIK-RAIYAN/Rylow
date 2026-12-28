"use client";

import type Lenis from "lenis";
import { usePathname } from "next/navigation";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";

const LenisContext = createContext<Lenis | null>(null);

/** The Lenis instance behind Locomotive Scroll, or null (reduced motion, not mounted yet). */
export function useLenis() {
  return useContext(LenisContext);
}

/**
 * Locomotive Scroll v5 (Lenis) for smooth wheel scrolling, on its own frame loop. It is only for
 * mice and trackpads (touch keeps native scrolling either way), so it loads after the page is idle
 * and only where the pointer is fine. Off under prefers-reduced-motion: native scrolling.
 */
export function SmoothScroll({ children }: { children: ReactNode }) {
  const [lenis, setLenis] = useState<Lenis | null>(null);
  const pathname = usePathname();
  const first = useRef(true);

  useEffect(() => {
    if (!matchMedia("(pointer: fine) and (prefers-reduced-motion: no-preference)").matches) return;
    let destroyed = false;
    let cleanup = () => {};
    const start = async () => {
      const { default: LocomotiveScroll } = await import("locomotive-scroll");
      if (destroyed) return;
      const instance = new LocomotiveScroll({
        lenisOptions: { duration: 1.05, wheelMultiplier: 1, touchMultiplier: 1 },
        autoStart: true,
      });
      setLenis(instance.lenisInstance);
      cleanup = () => instance.destroy();
    };
    // Safari has no requestIdleCallback: a short timer stands in.
    const idle = typeof window.requestIdleCallback === "function";
    const handle = idle ? window.requestIdleCallback(() => void start(), { timeout: 2000 }) : window.setTimeout(() => void start(), 800);
    return () => {
      destroyed = true;
      if (idle) window.cancelIdleCallback(handle);
      else clearTimeout(handle);
      cleanup();
      setLenis(null);
    };
  }, []);

  // A new page starts at the top (the view transition covers the jump).
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (pathname && !location.hash) lenis?.scrollTo(0, { immediate: true });
  }, [pathname, lenis]);

  return <LenisContext.Provider value={lenis}>{children}</LenisContext.Provider>;
}
