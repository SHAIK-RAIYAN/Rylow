import { useId } from "react";
import { RIDGES, STARS, TREES, VIEW } from "./ridges";
import "./landscape.css";

// A pine, 40 units tall, origin at its base centre.
const PINE = "M0 -40L-6 -26H-3L-9 -14H-5L-12 0H12L5 -14H9L3 -26H6Z";


// Haze between ranges: a soft band resting on the top of ridges 1 to 4 (tops at ~472/562/676/768).
const MIST = [
  { before: 1, y: 430, h: 150 },
  { before: 2, y: 525, h: 130 },
  { before: 3, y: 640, h: 120 },
  { before: 4, y: 735, h: 110 },
];

// Still stars are drawn as one path per brightness level (four levels) instead of a circle each,
// so the sky costs four elements, not a hundred and fifty; every ninth star twinkles on its own.
const TWINKLE = STARS.map((s, i) => ({ s, i })).filter(({ i }) => i % 9 === 0);
const STILL_STARS = (() => {
  const levels = new Map<number, string>();
  STARS.forEach((s, i) => {
    if (i % 9 === 0) return;
    const o = Math.round(s.o * 4) / 4 || 0.25;
    const r = s.r;
    const arc = `M${s.x - r} ${s.y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
    levels.set(o, (levels.get(o) ?? "") + arc);
  });
  return [...levels].map(([o, d]) => ({ o, d }));
})();
/**
 * The site's original landscape: sky, sun and moon, stars, five ridges, pines and a small cabin.
 * Every colour and the sun/moon positions come from CSS variables keyed to html[data-theme], so
 * switching the theme turns day into night in one transition (landscape.css). Server-rendered,
 * no script. `variant="footer"` crops to the lower ridges; `"wallpaper"` keeps the full sky.
 */
export function Landscape({
  variant = "wallpaper",
  className = "",
}: {
  variant?: "wallpaper" | "footer";
  className?: string;
}) {
  const id = useId().replace(/:/g, "");
  const viewBox = variant === "footer" ? `0 230 ${VIEW.w} 670` : `0 0 ${VIEW.w} ${VIEW.h}`;
  return (
    <svg
      viewBox={viewBox}
      preserveAspectRatio="xMidYMax slice"
      className={`landscape ${className}`}
      data-variant={variant}
      data-keep-transition
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={`${id}-sky`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" className="ls-sky-0" />
          <stop offset="0.55" className="ls-sky-1" />
          <stop offset="1" className="ls-sky-2" />
        </linearGradient>
        <radialGradient id={`${id}-glow`} cx="0.68" cy="0.62" r="0.6">
          <stop offset="0" className="ls-glow-0" />
          <stop offset="1" className="ls-glow-1" />
        </radialGradient>
        <linearGradient id={`${id}-mist`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" className="ls-mist-edge" />
          <stop offset="0.55" className="ls-mist-core" />
          <stop offset="1" className="ls-mist-edge" />
        </linearGradient>
        <radialGradient id={`${id}-halo`}>
          <stop offset="0" className="ls-halo-0" />
          <stop offset="1" className="ls-halo-1" />
        </radialGradient>
        {RIDGES.map((_, i) => (
          <linearGradient key={i} id={`${id}-rg${i}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" className={`ls-rg-top ls-rg${i}-top`} />
            <stop offset="0.6" className={`ls-rg-bot ls-rg${i}-bot`} />
          </linearGradient>
        ))}
        <mask id={`${id}-crescent`}>
          <rect x="-60" y="-60" width="120" height="120" fill="white" />
          <circle className="ls-crescent-cut" cx="14" cy="-8" r="26" fill="black" />
        </mask>
      </defs>

      <rect width={VIEW.w} height={VIEW.h} fill={`url(#${id}-sky)`} />
      <rect width={VIEW.w} height={VIEW.h} fill={`url(#${id}-glow)`} />

      <g className="ls-stars">
        {STILL_STARS.map((b) => (
          <path key={b.o} d={b.d} opacity={b.o} className="ls-star" />
        ))}
        {TWINKLE.map(({ s, i }) => (
          <circle
            key={i}
            cx={s.x}
            cy={s.y}
            r={s.r}
            opacity={s.o}
            className="ls-star ls-twinkle"
            style={{ animationDelay: `${(i % 7) * 0.7}s` }}
          />
        ))}
      </g>

      {/* Sun and moon sit behind the ridges, so the sun sets behind the range. */}
      <g className="ls-sun">
        <circle r="150" fill={`url(#${id}-halo)`} />
        <circle r="34" className="ls-sun-disc" />
      </g>
      <g className="ls-moon">
        <circle r="110" fill={`url(#${id}-halo)`} className="ls-moon-halo" />
        <g mask={`url(#${id}-crescent)`}>
          <circle r="26" className="ls-moon-disc" />
          {/* Faint craters, only on the lit part. */}
          <circle cx="-11" cy="-6" r="4" className="ls-crater" />
          <circle cx="-7" cy="9" r="2.6" className="ls-crater" />
          <circle cx="-17" cy="5" r="1.8" className="ls-crater" />
        </g>
      </g>

      {RIDGES.map((d, i) => (
        <g key={d.slice(0, 24)} className={`ls-layer ls-layer-${i}`}>
          {MIST.filter((m) => m.before === i).map((m) => (
            <rect key={m.y} x="-50" y={m.y} width={VIEW.w + 100} height={m.h} fill={`url(#${id}-mist)`} className="ls-mist" />
          ))}
          <path d={d} className={`ls-ridge ls-r${i}`} fill={`url(#${id}-rg${i})`} />
          {/* Rim light along the ridge line (moonlight at night, sunlight by day); the nearest
              range has none, its lower edge is the frame. */}
          {i < 4 && <path d={d} className="ls-rim" />}
          {TREES.filter((t) => t.layer === i).map((t) => (
            <path
              key={`${t.x}-${t.h}`}
              d={PINE}
              transform={`translate(${t.x} ${t.y}) scale(${(t.h / 40).toFixed(2)})`}
              className={`ls-tree ls-tree-${i}`}
            />
          ))}
          {i === 4 && (
            <g transform="translate(1188 790)" className="ls-cabin">
              <path d="M-22 0V-20L0 -36L22 -20V0Z" className="ls-cabin-body" />
              <path d="M-27 -18L0 -40L27 -18" className="ls-cabin-roof" />
              <rect x="-7" y="-15" width="9" height="9" rx="1" className="ls-window" />
              <rect x="8" y="-14" width="6" height="14" className="ls-door" />
              <circle cx="-2.5" cy="-10.5" r="11" className="ls-window-glow" />
            </g>
          )}
        </g>
      ))}
    </svg>
  );
}
