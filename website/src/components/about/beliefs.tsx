"use client";

import { useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { Reveal } from "@/components/motion/reveal";

// Each belief as a 20 x 12 bitmap in the R. mark's own pixel language: # ink, v violet, . empty.
const COLS = 20;
const ROWS = 12;
const ART: Record<string, string[]> = {
  // A shield with a check: nothing runs until you say yes.
  charge: [
    ".......######.......",
    ".....##......##.....",
    "....#..........#....",
    "....#..........#....",
    "....#.......v..#....",
    "....#......v...#....",
    "....#.v...v....#....",
    "....#..v.v.....#....",
    ".....#..v.....#.....",
    "......#......#......",
    ".......##..##.......",
    ".........##.........",
  ],
  // Four model chips wired to one Rylow in the middle: any of them.
  models: [
    ".###............###.",
    ".#v#............#v#.",
    ".###............###.",
    "....#..........#....",
    ".....##########.....",
    "......#.vvvv.#......",
    ".....##########.....",
    "....#..........#....",
    "...#............#...",
    ".###............###.",
    ".#v#............#v#.",
    ".###............###.",
  ],
  // A padlock: your code stays on your machine.
  yours: [
    "........####........",
    ".......#....#.......",
    "......#......#......",
    "......#......#......",
    "....############....",
    "....#..........#....",
    "....#....vv....#....",
    "....#....vv....#....",
    "....#.....v....#....",
    "....#..........#....",
    "....############....",
    "....................",
  ],
  // A checklist with one honest cross: what works, and what has not been tested.
  honest: [
    "....................",
    "..v.v...##########..",
    "...v................",
    "....................",
    "..v.v...########....",
    "...v................",
    "....................",
    "..#.#...#######.....",
    "...#................",
    "..#.#...............",
    "....................",
    "....................",
  ],
};

const BELIEFS = [
  { id: "charge", title: "You stay in charge.", text: "Rylow shows every edit and command before it runs, and /undo puts your files back." },
  { id: "models", title: "Any model, no lock-in.", text: "Free, local or your own key. Switch mid-chat. Small models get extra help to stay on track." },
  { id: "yours", title: "Your code stays yours.", text: "No account and no usage data. With a local model, nothing leaves your machine." },
  { id: "honest", title: "Honest about what works.", text: "Rylow is in alpha. What has and has not been tested is written down, in the open." },
];

const cell = (art: string[], x: number, y: number) => (art[y]?.[x] ?? ".") as "#" | "v" | ".";

/**
 * "What Rylow believes" as a pixel display: each belief draws itself in the mark's pixels. Moving
 * to another belief, every pixel eases to its new state along a diagonal ripple from the top
 * left; pixels near the pointer swell a little, like a lens over the display. The list runs on
 * its own while in view (paused while you point at it); reduced motion switches without ripple.
 */
export function Beliefs() {
  const [on, setOn] = useState(0);
  const [held, setHeld] = useState(false);
  const [inView, setInView] = useState(false);
  // The display starts dark and draws its first picture the first time it scrolls into view.
  const [entered, setEntered] = useState(false);
  useEffect(() => {
    if (inView) setEntered(true);
  }, [inView]);
  const reduce = useReducedMotion();
  const root = useRef<HTMLElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const raf = useRef(0);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.4 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!inView || held || reduce) return;
    const t = window.setTimeout(() => setOn((i) => (i + 1) % BELIEFS.length), 4200);
    return () => clearTimeout(t);
  }, [on, inView, held, reduce]);

  // The lens: pixels within ~4 cells of the pointer scale up, falling off smoothly.
  const lens = (e: React.PointerEvent<SVGSVGElement>) => {
    if (reduce) return;
    const s = svg.current;
    if (!s) return;
    const r = s.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * COLS;
    const py = ((e.clientY - r.top) / r.height) * ROWS;
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      for (const rect of s.querySelectorAll<SVGRectElement>("rect")) {
        const d = Math.hypot(Number(rect.dataset.x) + 0.5 - px, Number(rect.dataset.y) + 0.5 - py);
        const k = Math.max(0, 1 - d / 4);
        rect.style.setProperty("--lens", (1 + 0.45 * k * k).toFixed(3));
      }
    });
  };
  const clearLens = () => {
    cancelAnimationFrame(raf.current);
    for (const rect of svg.current?.querySelectorAll<SVGRectElement>("rect") ?? []) rect.style.setProperty("--lens", "1");
  };

  const art = entered ? ART[BELIEFS[on].id] : [];
  return (
    <section ref={root} aria-labelledby="beliefs" className="mt-24">
      <Reveal as="h2" id="beliefs" className="reveal text-[13px] font-medium text-ink-3">
        What Rylow believes
      </Reveal>
      <div className="beliefs mt-6" onPointerLeave={() => setHeld(false)}>
        <ul className="beliefs-list">
          {BELIEFS.map((b, i) => (
            <Reveal as="li" key={b.id} className="reveal" delay={100 + i * 90}>
              <button
                type="button"
                className="belief"
                data-on={i === on}
                aria-pressed={i === on}
                onClick={() => {
                  setOn(i);
                  setHeld(true);
                }}
                onPointerEnter={() => {
                  setOn(i);
                  setHeld(true);
                }}
                onFocus={() => {
                  setOn(i);
                  setHeld(true);
                }}
              >
                <span className="belief-title">{b.title}</span>
                <span className="belief-text">
                  <span className="belief-clip">{b.text}</span>
                </span>
                {i === on && inView && !held && !reduce && <span key={on} className="belief-progress" />}
              </button>
            </Reveal>
          ))}
        </ul>

        <Reveal className="reveal beliefs-display" delay={180}>
          <svg aria-hidden="true" ref={svg} viewBox={`0 0 ${COLS * 4} ${ROWS * 4}`} className="beliefs-svg" onPointerMove={lens} onPointerLeave={clearLens}>
            {Array.from({ length: ROWS }, (_, y) =>
              Array.from({ length: COLS }, (_, x) => {
                const c = cell(art, x, y);
                return (
                  <rect
                    key={`${x}-${y}`}
                    data-x={x}
                    data-y={y}
                    x={x * 4 + 0.35}
                    y={y * 4 + 0.35}
                    width="3.3"
                    height="3.3"
                    rx="0.5"
                    className="px"
                    data-s={c === "#" ? "ink" : c === "v" ? "violet" : "off"}
                    style={{ "--d": `${(x + y) * 16}ms` } as React.CSSProperties}
                  />
                );
              }),
            )}
          </svg>
        </Reveal>
      </div>
    </section>
  );
}
