"use client";

import { useEffect, useRef } from "react";
import { Backdrop } from "./backdrop";

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * The hero's pixel field. It belongs to the hero only: it fades out exactly as the session
 * stage grows to the full screen width (the stage's own expansion curve, smooth(0, 0.07, p)),
 * and on phones, where the session is a list, as that list reaches the top of the screen.
 */
export function HomeBackdrop() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const vh = window.innerHeight;
      const stage = document.querySelector<HTMLElement>(".session-wrap");
      const list = document.querySelector<HTMLElement>(".session-list-only");
      let fade = 1;
      if (stage && stage.offsetHeight > 0) {
        const top = stage.getBoundingClientRect().top;
        const p = clamp(-top / Math.max(1, stage.offsetHeight - vh));
        fade = top > 0 ? 1 : 1 - smooth(0, 0.07, p);
      } else if (list && list.offsetHeight > 0) {
        fade = clamp(list.getBoundingClientRect().top / (vh * 0.6));
      }
      host.style.opacity = fade.toFixed(3);
      // Fully faded: stop painting until it comes back.
      host.dataset.off = fade < 0.01 ? "true" : "false";
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);
  return (
    <div ref={ref} className="hero-backdrop">
      <Backdrop />
    </div>
  );
}
