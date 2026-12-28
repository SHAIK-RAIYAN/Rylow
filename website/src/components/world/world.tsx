"use client";

import { useEffect, useRef } from "react";
import { onThemeChange, readPalette } from "@/lib/theme-colors";

// What each chapter of the page asks of the world, and how much veil its copy needs.
const CHAPTERS: Record<string, { aurora: number; flies: number; dawn: number; veil: number }> = {
  dusk: { aurora: 0, flies: 0, dawn: 0, veil: 0.18 },
  night: { aurora: 0, flies: 0, dawn: 0, veil: 0.5 },
  stage: { aurora: 0, flies: 0, dawn: 0, veil: 0 },
  aurora: { aurora: 1, flies: 0, dawn: 0, veil: 0.35 },
  flies: { aurora: 0.25, flies: 1, dawn: 0, veil: 0.4 },
  dawn: { aurora: 0, flies: 0, dawn: 1, veil: 0.12 },
};

/**
 * The home page's background (see world-shader.ts): one journey down a valley over one night's
 * work. The scroll moves the camera; the section in view (its data-world attribute) sets the
 * sky and a soft veil under reading-heavy copy. While it runs, the session stage and the footer
 * show it instead of their own landscapes. Without WebGL2 (or on a software GPU) the page keeps
 * those landscapes; reduced motion draws still frames.
 */
export function World() {
  const host = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const veilRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    const canvas = canvasRef.current;
    const veil = veilRef.current;
    if (!el || !canvas || !veil) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let disposed = false;
    let cleanup = () => {};
    // Fetch the shader module at once, in parallel with the rest of the page.
    const worldModule = import("./world-shader");

    const start = async () => {
      const { createWorld } = await worldModule;
      if (disposed) return;
      let px = 4;
      const world = await createWorld(canvas, px);
      if (!world) return;
      // Unmounted while the shader compiled: never leave a second world drawing into this canvas.
      if (disposed) {
        world.dispose();
        return;
      }
      const pal = readPalette();
      world.setDay(!pal.dark, true);
      world.setViolet(pal.violet);
      let isDay = !pal.dark;
      document.documentElement.dataset.world = "on";
      let raf = 0;
      let dirty = true;
      let stillTimer = 0;
      const t0 = performance.now();

      // The section across the middle of the screen sets the sky. In the gap between two
      // sections the sky of the one above stays, so it never drops back to dusk in between.
      const chapter = () => {
        const mid = window.innerHeight * 0.5;
        let name = "dusk";
        for (const s of document.querySelectorAll<HTMLElement>("[data-world]")) {
          if (s.offsetHeight === 0) continue;
          const r = s.getBoundingClientRect();
          if (r.top > mid) continue;
          const own = s.dataset.world ?? name;
          name = r.bottom >= mid && s.classList.contains("session-wrap") ? "stage" : own;
        }
        return CHAPTERS[name] ?? CHAPTERS.dusk;
      };
      const onScroll = () => {
        const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        const c = chapter();
        world.set({ progress: Math.min(1, window.scrollY / max), aurora: c.aurora, flies: c.flies, dawn: c.dawn });
        // A little more veil in daylight and on phones (copy spans the width there).
        const boost = (isDay ? 0.2 : 0) + (window.innerWidth < 640 ? 0.15 : 0);
        veil.style.opacity = String(c.veil > 0 ? Math.min(0.85, c.veil + boost) : 0);
        // Reduced motion redraws once the scroll settles.
        clearTimeout(stillTimer);
        stillTimer = window.setTimeout(() => {
          dirty = true;
        }, 120);
      };

      // 30 fps is enough for a slow scene. A sustained slowdown (3 s of frames under ~16 fps)
      // coarsens the pixels; a burst of fast scrolling does not.
      let last = 0;
      const slow: number[] = [];
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop);
        if (document.hidden) return;
        if (reduce) {
          if (!dirty) return;
          dirty = false;
          world.frame(30000);
          return;
        }
        if (now - last < 32) return;
        if (last) slow.push(now - last);
        last = now;
        world.frame(now - t0);
        if (slow.length >= 90) {
          const p50 = slow.sort((a, b) => a - b)[45];
          slow.length = 0;
          if (p50 > 60 && px < 7) {
            px += 1.5;
            world.setPixel(px);
            world.frame(now - t0);
          }
        }
      };
      const onMove = (e: PointerEvent) => {
        if (e.pointerType !== "mouse" || reduce) return;
        world.setPointer(e.clientX / window.innerWidth - 0.5, 0.5 - e.clientY / window.innerHeight);
      };
      // Resizing clears the canvas, so redraw at once.
      const onResize = () => {
        world.resize();
        onScroll();
        world.frame(reduce ? 30000 : performance.now() - t0);
      };
      const offTheme = onThemeChange(() =>
        requestAnimationFrame(() => {
          const pl = readPalette();
          world.setDay(!pl.dark, reduce);
          world.setViolet(pl.violet);
          isDay = !pl.dark;
          onScroll();
          dirty = true;
        }),
      );

      onScroll();
      el.dataset.ready = "true";
      // The first frame now; the animation once the page has loaded and settled.
      world.frame(30000);
      dirty = false;
      const go = () => {
        if (!disposed) raf = requestAnimationFrame(loop);
      };
      if (document.readyState === "complete") setTimeout(go, 1200);
      else window.addEventListener("load", () => setTimeout(go, 1200), { once: true });
      window.addEventListener("scroll", onScroll, { passive: true });
      window.addEventListener("pointermove", onMove, { passive: true });
      window.addEventListener("resize", onResize);
      // The canvas's own box changing (layout settling after a refresh) resizes it too.
      const ro = new ResizeObserver(() => onResize());
      ro.observe(canvas);
      cleanup = () => {
        cancelAnimationFrame(raf);
        clearTimeout(stillTimer);
        ro.disconnect();
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("resize", onResize);
        offTheme();
        world.dispose();
        delete document.documentElement.dataset.world;
      };
    };

    const run = () => {
      start().catch((err) => console.warn("world: failed to start, keeping the page's own landscapes", err));
    };
    // The GPU work starts at the first idle moment: the module is already fetched by then, and
    // the page's own loading is never held up by the shader compile.
    if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout: 1000 });
    else setTimeout(run, 250);
    // If the GPU drops the context, start again once the browser restores it.
    const onLost = (e: Event) => {
      e.preventDefault();
      cleanup();
      cleanup = () => {};
    };
    const onRestored = () => {
      if (!disposed) run();
    };
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    return () => {
      disposed = true;
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      cleanup();
    };
  }, []);

  return (
    <div ref={host} className="world" aria-hidden="true">
      <canvas ref={canvasRef} className="world-canvas" />
      <div ref={veilRef} className="world-veil" />
    </div>
  );
}
