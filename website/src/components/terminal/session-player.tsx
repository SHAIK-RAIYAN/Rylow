"use client";

import { useEffect, useRef, useState } from "react";
import { type Frame, Screen } from "./screen";

export type Beat = { frame: string; ms: number };

/**
 * Plays captured Rylow frames in order, swapping them instantly the way a terminal redraws.
 * Plays only while on screen and the tab is visible; reduced motion shows the poster frame.
 * Both theme captures are rendered and CSS shows the one matching html[data-theme], so the
 * server render and the first client render always agree.
 */
export function SessionPlayer({
  dark,
  light,
  beats,
  poster,
  className = "",
  rows,
  fromRow,
}: {
  dark: Record<string, Frame>;
  light: Record<string, Frame>;
  beats: Beat[];
  poster: string;
  className?: string;
  rows?: number;
  fromRow?: number;
}) {
  const [i, setI] = useState(() => Math.max(0, beats.findIndex((b) => b.frame === poster)));
  const root = useRef<HTMLDivElement>(null);
  const playing = useRef(false);

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let timer: number | undefined;
    let visible = false;
    const tick = () => {
      setI((n) => {
        const next = (n + 1) % beats.length;
        timer = window.setTimeout(tick, beats[next].ms);
        return next;
      });
    };
    const update = () => {
      const should = visible && document.visibilityState === "visible";
      if (should && !playing.current) {
        playing.current = true;
        setI(0);
        timer = window.setTimeout(tick, beats[0].ms);
      } else if (!should && playing.current) {
        playing.current = false;
        clearTimeout(timer);
      }
    };
    const io = new IntersectionObserver(
      ([e]) => {
        visible = e.isIntersecting;
        update();
      },
      { threshold: 0.35 },
    );
    if (root.current) io.observe(root.current);
    document.addEventListener("visibilitychange", update);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", update);
      clearTimeout(timer);
    };
  }, [beats]);

  const name = beats[i]?.frame ?? poster;
  return (
    <div ref={root} className={className}>
      <Screen frame={dark[name]} theme="dark" className="only-dark" rows={rows} fromRow={fromRow} />
      <Screen frame={light[name]} theme="light" className="only-light" rows={rows} fromRow={fromRow} />
    </div>
  );
}
