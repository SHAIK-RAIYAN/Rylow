"use client";

import { useEffect, useRef, useState } from "react";
import { Backdrop, onThemeChange, readPalette } from "./backdrop";

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * How much of the hero is left: 1 at the top, 0 once the session stage fills the screen width
 * (the stage's own expansion curve, smooth(0, 0.07, p)); on phones, as the session list nears the top.
 */
function heroLeft(): number {
  const vh = window.innerHeight;
  const stage = document.querySelector<HTMLElement>(".session-wrap");
  const list = document.querySelector<HTMLElement>(".session-list-only");
  if (stage && stage.offsetHeight > 0) {
    const top = stage.getBoundingClientRect().top;
    const p = clamp(-top / Math.max(1, stage.offsetHeight - vh));
    // Undoing starts while the stage is still rising (1 -> 0.35), and ends as it reaches full
    // width (0.35 -> 0): one continuous curve.
    if (top > 0) return 0.35 + 0.65 * smooth(0, 0.6, top / vh);
    return 0.35 * (1 - smooth(0, 0.07, p));
  }
  if (list && list.offsetHeight > 0) return clamp(list.getBoundingClientRect().top / (vh * 0.6));
  return 1;
}

/**
 * The hero's ground: Blockwork. A sea of blocks is built in front of you on load (they fall in
 * from the sky, nearest first), swells slowly, rises and turns violet under the pointer, and a
 * few blocks light up and fade on their own. Scrolling into the session undoes it: the blocks lift
 * back into the sky; scrolling back builds it again. WebGL2 is loaded at idle after first paint;
 * without it (or if it fails) the 2D pixel field stands in. Reduced motion: one still frame.
 */
export function HomeBackdrop() {
  const host = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const el = host.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let disposed = false;
    let cleanup = () => {};

    const start = async () => {
      const [{ createBlocks }, { seaScene }] = await Promise.all([import("@/components/blocks/engine"), import("@/components/blocks/scenes")]);
      if (disposed) return;
      const small = window.innerWidth < 640;
      const blocks = createBlocks(canvas, seaScene(small), readPalette(), small ? 1.25 : 1.5);
      if (!blocks) {
        setFallback(true);
        return;
      }
      let raf = 0;
      let visible = !document.hidden;
      const t0 = performance.now();
      const INTRO_MS = 2600;
      let left = heroLeft();

      const draw = (now: number) => {
        const intro = reduce ? 1 : Math.min(1, (now - t0) / INTRO_MS);
        blocks.setMorph(intro * left);
        blocks.frame(reduce ? 0 : now - t0);
      };
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop);
        if (!visible || left <= 0.001) return;
        draw(now);
      };
      const onScroll = () => {
        left = heroLeft();
        el.style.opacity = String(Math.min(1, left * 4));
        el.dataset.off = left <= 0.001 ? "true" : "false";
        if (reduce) draw(performance.now());
      };
      const onMove = (e: PointerEvent) => {
        if (e.pointerType !== "mouse" || reduce) return;
        const x = (e.clientX / window.innerWidth) * 2 - 1;
        const y = 1 - (e.clientY / window.innerHeight) * 2;
        blocks.setPointer(x, y, true);
        // A little parallax: the camera leans toward the pointer.
        blocks.setOrbit(x * 0.045, -y * 0.018);
      };
      const onLeave = () => {
        blocks.setPointer(0, 0, false);
        blocks.setOrbit(0, 0);
      };
      const onVis = () => {
        visible = !document.hidden;
      };
      const onResize = () => {
        blocks.resize();
        onScroll();
        if (reduce) draw(performance.now());
      };
      const offTheme = onThemeChange(() =>
        requestAnimationFrame(() => {
          blocks.setPalette(readPalette());
          if (reduce) draw(performance.now());
        }),
      );

      onScroll();
      el.dataset.ready = "true";
      if (reduce) draw(performance.now());
      else raf = requestAnimationFrame(loop);
      window.addEventListener("scroll", onScroll, { passive: true });
      window.addEventListener("resize", onResize);
      window.addEventListener("pointermove", onMove, { passive: true });
      document.documentElement.addEventListener("pointerleave", onLeave);
      document.addEventListener("visibilitychange", onVis);
      cleanup = () => {
        cancelAnimationFrame(raf);
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("resize", onResize);
        window.removeEventListener("pointermove", onMove);
        document.documentElement.removeEventListener("pointerleave", onLeave);
        document.removeEventListener("visibilitychange", onVis);
        offTheme();
        blocks.dispose();
      };
    };

    // After first paint and the browser's own work: the hero text never waits for the blocks.
    const idle = (cb: () => void) =>
      typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(cb, { timeout: 1200 }) : setTimeout(cb, 300);
    idle(() => {
      start().catch((err) => {
        console.warn("blocks: failed to start, using the fallback", err);
        if (!disposed) setFallback(true);
      });
    });
    return () => {
      disposed = true;
      cleanup();
    };
  }, []);

  return (
    <div ref={host} className="hero-backdrop" aria-hidden="true">
      {fallback ? <Backdrop /> : <canvas ref={canvasRef} className="blocks-canvas" />}
    </div>
  );
}
