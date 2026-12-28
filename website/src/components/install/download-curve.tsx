"use client";

import { type PointerEvent, useMemo, useState } from "react";
import type { Day } from "@/lib/use-downloads";

const PAD = 3;

/** Monotone cubic (Fritsch–Carlson) through the points: smooth, and never dips below the data. */
function monotonePath(pts: { x: number; y: number }[]) {
  const n = pts.length;
  if (n < 2) return "";
  const dx: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1].x - pts[i].x);
    m.push((pts[i + 1].y - pts[i].y) / dx[i]);
  }
  const t = [m[0]];
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2);
  t.push(m[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / m[i];
    const b = t[i + 1] / m[i];
    const h = a * a + b * b;
    if (h > 9) {
      const s = 3 / Math.sqrt(h);
      t[i] = s * a * m[i];
      t[i + 1] = s * b * m[i];
    }
  }
  let d = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${(pts[i].x + h).toFixed(1)} ${(pts[i].y + t[i] * h).toFixed(1)} ${(pts[i + 1].x - h).toFixed(1)} ${(pts[i + 1].y - t[i + 1] * h).toFixed(1)} ${pts[i + 1].x.toFixed(1)} ${pts[i + 1].y.toFixed(1)}`;
  }
  return d;
}

const fmt = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" });

/**
 * Every real npm download since the package was created, as a running total: a curve that only
 * climbs. It draws itself in once the install box is built; pointing at it reads out any day.
 */
export function DownloadCurve({ daily, show, width: W = 148, height: H = 30 }: { daily: Day[]; show: boolean; width?: number; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const { pts, line, area, totals } = useMemo(() => {
    let run = 0;
    const totals = daily.map(([, n]) => (run += n));
    const max = Math.max(1, totals[totals.length - 1]);
    const pts = totals.map((v, i) => ({
      x: PAD + (i / Math.max(1, totals.length - 1)) * (W - PAD * 2),
      y: H - PAD - (v / max) * (H - PAD * 2),
    }));
    const line = monotonePath(pts);
    const last = pts[pts.length - 1];
    return { pts, line, area: `${line}L${last.x} ${H}L${pts[0].x} ${H}Z`, totals };
  }, [daily, W, H]);

  const move = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i].x - x) < Math.abs(pts[best].x - x)) best = i;
    setHover(best);
  };

  const i = hover ?? pts.length - 1;
  const p = pts[i];
  const total = totals[totals.length - 1];
  return (
    <div className="dl-curve" data-show={show}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width={W}
        height={H}
        className="overflow-visible"
        onPointerMove={move}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label={`${total.toLocaleString("en")} npm downloads in total since ${fmt(daily[0][0])}`}
      >
        <defs>
          <linearGradient id="dl-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--violet)" stopOpacity="0.28" />
            <stop offset="1" stopColor="var(--violet)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area} fill="url(#dl-fill)" className="dl-area" />
        <path d={line} fill="none" stroke="var(--violet)" strokeWidth="1.5" strokeLinecap="round" pathLength={1} className="dl-line" />
        {hover !== null && <line x1={p.x} x2={p.x} y1={0} y2={H} stroke="var(--line-strong)" strokeWidth="1" />}
        <circle cx={p.x} cy={p.y} r="2.75" fill="var(--violet)" className="dl-dot" />
        <circle cx={p.x} cy={p.y} r="5.5" fill="none" stroke="var(--violet)" strokeOpacity="0.35" className="dl-dot" />
      </svg>
      <span className="dl-read tabular" aria-live="polite">
        {hover === null ? (
          <>
            <span className="text-ink-2">{total.toLocaleString("en")}</span> total
          </>
        ) : (
          <>
            {fmt(daily[i][0])} <span className="text-ink-2">+{daily[i][1]}</span>
          </>
        )}
      </span>
    </div>
  );
}
