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
 * Locomotive Scroll v5 (Lenis) for smooth wheel scrolling, driven by GSAP's ticker so
 * ScrollTrigger and Lenis share one frame. Off under prefers-reduced-motion: the page keeps
 * native scrolling. Touch keeps native scrolling either way (Lenis default).
 */
export function SmoothScroll({ children }: { children: ReactNode }) {
  const [lenis, setLenis] = useState<Lenis | null>(null);
  const pathname = usePathname();
  const first = useRef(true);

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let destroyed = false;
    let cleanup = () => {};
    (async () => {
      const [{ default: LocomotiveScroll }, { gsap }, { ScrollTrigger }] = await Promise.all([
        import("locomotive-scroll"),
        import("gsap"),
        import("gsap/ScrollTrigger"),
      ]);
      if (destroyed) return;
      gsap.registerPlugin(ScrollTrigger);
      const tick = (time: number) => instance.lenisInstance?.raf(time * 1000);
      const instance = new LocomotiveScroll({
        lenisOptions: { duration: 1.05, wheelMultiplier: 1, touchMultiplier: 1 },
        autoStart: false,
        initCustomTicker: () => gsap.ticker.add(tick),
        destroyCustomTicker: () => gsap.ticker.remove(tick),
        scrollCallback: () => ScrollTrigger.update(),
      });
      gsap.ticker.lagSmoothing(0);
      setLenis(instance.lenisInstance);
      cleanup = () => instance.destroy();
    })();
    return () => {
      destroyed = true;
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
