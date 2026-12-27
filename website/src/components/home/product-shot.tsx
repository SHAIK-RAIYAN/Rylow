"use client";

import { useEffect, useRef } from "react";
import { Landscape } from "@/components/landscape/landscape";
import { MacWindow } from "@/components/terminal/mac-window";
import type { Frame } from "@/components/terminal/screen";
import { type Beat, SessionPlayer } from "@/components/terminal/session-player";
import heroDark from "@/data/frames/hero-dark.json";
import heroLight from "@/data/frames/hero-light.json";

const dark = heroDark as unknown as Record<string, Frame>;
const light = heroLight as unknown as Record<string, Frame>;

// One task, start to finish: welcome, the prompt, reading, the edit approval, the test
// approval, the finished answer. The poster (what a still shows) is the edit approval.
const beats: Beat[] = [
  { frame: "welcome", ms: 1800 },
  { frame: "typed", ms: 1500 },
  { frame: "working", ms: 1500 },
  { frame: "approval-edit", ms: 2600 },
  { frame: "approval-shell", ms: 2200 },
  { frame: "done", ms: 3400 },
];

/**
 * The product shot (owner brief K2): a macOS-style window running a real Rylow session, on the
 * site's landscape as wallpaper (night in dark mode, day in light). Scroll scene: the card
 * settles from 0.94 and the window rises 48px as it enters; reduced motion shows it at rest.
 */
export function ProductShot() {
  const card = useRef<HTMLDivElement>(null);
  const win = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let ctx: { revert: () => void } | undefined;
    let cancelled = false;
    (async () => {
      const [{ gsap }, { ScrollTrigger }] = await Promise.all([import("gsap"), import("gsap/ScrollTrigger")]);
      if (cancelled) return;
      gsap.registerPlugin(ScrollTrigger);
      ctx = gsap.context(() => {
        gsap.fromTo(
          card.current,
          { scale: 0.94, borderRadius: 28 },
          {
            scale: 1,
            borderRadius: 20,
            ease: "none",
            scrollTrigger: { trigger: card.current, start: "top 95%", end: "top 30%", scrub: 0.6 },
          },
        );
        gsap.fromTo(
          win.current,
          { y: 48 },
          {
            y: 0,
            ease: "none",
            scrollTrigger: { trigger: card.current, start: "top 95%", end: "top 30%", scrub: 0.6 },
          },
        );
      });
    })();
    return () => {
      cancelled = true;
      ctx?.revert();
    };
  }, []);

  return (
    <figure className="relative">
      <div
        ref={card}
        className="relative overflow-hidden rounded-[20px] will-change-transform"
        style={{ boxShadow: "0 0 0 1px var(--line)" }}
      >
        <div className="absolute inset-0">
          <Landscape />
        </div>
        <div className="relative px-[5%] pt-[6%] pb-[7%] max-sm:px-3 max-sm:pt-5 max-sm:pb-6">
          <div ref={win} className="will-change-transform">
            <MacWindow title="api — rylow — 92×30">
              <div className="term-fit">
                <SessionPlayer dark={dark} light={light} beats={beats} poster="approval-edit" />
              </div>
            </MacWindow>
          </div>
        </div>
      </div>
      <figcaption className="mt-3 text-[12.5px] text-ink-3">
        Real Rylow output from the CLI, drawn in the browser. The model here is a scripted demo.
      </figcaption>
    </figure>
  );
}
