"use client";

import { usePathname } from "next/navigation";
import { useLayoutEffect, useRef, useState } from "react";

const COLS = 16;
const ROWS = 10;
const CELLS = Array.from({ length: COLS * ROWS }, (_, i) => ({ x: i % COLS, y: Math.floor(i / COLS) }));

/**
 * Moving between the site's parts (home, docs, about) uncovers the new page through a grid of
 * blocks that shrink away in a diagonal ripple: the Blockwork motion, used once per arrival. Pages
 * inside the same part (docs to docs) change without it. Reduced motion: nothing.
 */
export function BlockWipe() {
  const pathname = usePathname();
  const section = pathname.split("/")[1] ?? "";
  const last = useRef(section);
  const [run, setRun] = useState(0);

  // Layout effect: the blocks are in place before the new page paints, so it never flashes.
  useLayoutEffect(() => {
    if (section === last.current) return;
    last.current = section;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    setRun((n) => n + 1);
    const t = window.setTimeout(() => setRun(0), 1100);
    return () => clearTimeout(t);
  }, [section]);

  if (!run) return null;
  return (
    <div key={run} className="block-wipe" aria-hidden="true" style={{ "--cols": COLS, "--rows": ROWS } as React.CSSProperties}>
      {CELLS.map((c) => (
        <span key={`${c.x}-${c.y}`} style={{ "--d": `${(c.x + c.y) * 24}ms` } as React.CSSProperties} />
      ))}
    </div>
  );
}
