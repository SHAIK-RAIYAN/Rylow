"use client";

import { useEffect, useRef, useState } from "react";
import { PixelWordmarkPrint } from "@/components/brand/logo";
import { onThemeChange, readPalette } from "@/components/backdrop/backdrop";

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/**
 * RYLOW. built from blocks as it scrolls into view, left to right like the CLI printing its
 * banner, the violet dot last. Scrolling back takes it apart: /undo as a gesture. The camera
 * leans with the pointer so the blocks show their depth. The pixel SVG underneath is the
 * accessible name and the fallback (no WebGL2, failure, reduced motion).
 */
export function BlocksWordmark() {
  const host = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState(false);

  useEffect(() => {
    const el = host.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let disposed = false;
    let cleanup = () => {};
    let started = false;

    const start = async () => {
      started = true;
      const [{ createBlocks }, { wordmarkScene }] = await Promise.all([import("./engine"), import("./scenes")]);
      if (disposed) return;
      const blocks = createBlocks(canvas, wordmarkScene(), readPalette());
      if (!blocks) return;
      setLive(true);
      let raf = 0;
      let inView = true;
      const t0 = performance.now();
      const progress = () => {
        const r = el.getBoundingClientRect();
        const vh = window.innerHeight;
        return clamp((vh * 0.95 - r.top) / (vh * 0.55));
      };
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop);
        if (!inView || document.hidden) return;
        blocks.setMorph(progress());
        blocks.frame(now - t0);
      };
      const onMove = (e: PointerEvent) => {
        if (e.pointerType !== "mouse") return;
        const r = canvas.getBoundingClientRect();
        const x = ((e.clientX - r.left) / r.width) * 2 - 1;
        const y = 1 - ((e.clientY - r.top) / r.height) * 2;
        blocks.setPointer(x, y, Math.abs(x) <= 1.1 && Math.abs(y) <= 1.4);
        blocks.setOrbit(Math.max(-1, Math.min(1, x)) * 0.16, -Math.max(-1, Math.min(1, y)) * 0.07);
      };
      const io = new IntersectionObserver(([e]) => {
        inView = e.isIntersecting;
      });
      io.observe(el);
      const onResize = () => blocks.resize();
      const offTheme = onThemeChange(() => requestAnimationFrame(() => blocks.setPalette(readPalette())));
      raf = requestAnimationFrame(loop);
      window.addEventListener("pointermove", onMove, { passive: true });
      window.addEventListener("resize", onResize);
      cleanup = () => {
        cancelAnimationFrame(raf);
        io.disconnect();
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("resize", onResize);
        offTheme();
        blocks.dispose();
      };
    };

    // Load the engine only when the close is getting near.
    const near = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting || started) return;
        near.disconnect();
        start().catch((err) => console.warn("blocks: wordmark failed, keeping the pixel SVG", err));
      },
      { rootMargin: "100% 0px" },
    );
    near.observe(el);
    return () => {
      disposed = true;
      near.disconnect();
      cleanup();
    };
  }, []);

  return (
    <div ref={host} className="blocks-wordmark" data-live={live}>
      <PixelWordmarkPrint className="blocks-wordmark-svg h-auto w-full text-ink" />
      <canvas ref={canvasRef} className="blocks-wordmark-canvas" aria-hidden="true" />
    </div>
  );
}
