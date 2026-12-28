"use client";

import { forwardRef, useImperativeHandle, useRef } from "react";

/**
 * The CLI's voice wave on the web (packages/tui voice-wave): one thin line holding a single
 * small Gaussian bump, y = A·exp(-(x-c)²/(2σ²)), tails sloping to the baseline, brighter toward
 * the peak. Driven imperatively (no React state per frame): `draw(t, level, presence)`.
 */
export type WaveHandle = { draw: (t: number, level: number, presence: number) => void };

const W = 640;
const H = 56;
const BASE = 46;

export const VoiceWave = forwardRef<WaveHandle, { className?: string }>(function VoiceWave({ className = "" }, ref) {
  const path = useRef<SVGPathElement>(null);
  const clip = useRef<SVGRectElement>(null);

  useImperativeHandle(ref, () => ({
    draw(t, level, presence) {
      // presence 0..1: the line draws outward from the centre (first 57%), then the bump rises
      // with a small overshoot. level 0..1: the voice, lifting from 40% rest toward full height.
      const p = Math.max(0, Math.min(1, presence));
      const lineP = Math.min(1, p / 0.57);
      const bumpP = Math.max(0, (p - 0.57) / 0.43);
      const over = bumpP < 1 ? 1 + 0.06 * Math.sin(bumpP * Math.PI) : 1;
      const breathe = 1 + 0.05 * Math.sin(t * 2 * Math.PI * 0.4);
      const amp = (0.4 + 0.6 * level) * breathe * over * bumpP * 34;
      const sigma = (0.11 + 0.04 * level) * W;
      const c = W / 2 + Math.sin(t * 2 * Math.PI * 0.11) * 0.02 * W;
      let d = "";
      for (let x = 0; x <= W; x += 4) {
        const y = BASE - amp * Math.exp(-((x - c) ** 2) / (2 * sigma * sigma));
        d += `${x === 0 ? "M" : "L"}${x} ${y.toFixed(2)}`;
      }
      path.current?.setAttribute("d", d);
      const half = (W / 2) * lineP;
      clip.current?.setAttribute("x", String(W / 2 - half));
      clip.current?.setAttribute("width", String(half * 2));
      if (path.current) path.current.style.opacity = String(Math.min(1, lineP * 1.4));
    },
  }));

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={className} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="wave-grad" x1="0" x2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.15" />
          <stop offset="0.5" stopColor="currentColor" stopOpacity="1" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0.15" />
        </linearGradient>
        <clipPath id="wave-clip">
          <rect ref={clip} x={W / 2} y="0" width="0" height={H} />
        </clipPath>
      </defs>
      <path
        ref={path}
        d={`M0 ${BASE}L${W} ${BASE}`}
        fill="none"
        stroke="url(#wave-grad)"
        strokeWidth="2"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
        clipPath="url(#wave-clip)"
      />
    </svg>
  );
});
