"use client";

import { useTheme } from "./use-theme";

/**
 * Sun ↔ moon morph. The same disc becomes the crescent (a mask disc slides over it) while the
 * rays shrink and turn: one object changing state, not two icons swapping. State comes from
 * html[data-theme] in CSS, so the server render and the first client render always match.
 * Occasional action: 400ms on the strong ease-out; reduced motion keeps only a fade.
 */
export function ThemeToggle({ className = "" }: { className?: string }) {
  const { toggle } = useTheme();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label="Switch theme"
      title="Switch theme"
      className={`theme-toggle pressable grid size-8 place-items-center rounded-lg text-ink-2 transition-colors duration-150 hover:bg-bg-hover hover:text-ink ${className}`}
      data-keep-transition
    >
      <svg viewBox="0 0 24 24" className="size-[18px] overflow-visible" aria-hidden="true">
        <mask id="theme-moon-mask">
          <rect x="-4" y="-4" width="32" height="32" fill="white" />
          <circle className="tt-mask" cx="17" cy="7" r="6.5" fill="black" />
        </mask>
        <circle className="tt-core" cx="12" cy="12" r="8" fill="currentColor" mask="url(#theme-moon-mask)" />
        <g className="tt-rays" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
          {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
            <line key={a} x1="12" y1="1.75" x2="12" y2="3.75" transform={`rotate(${a} 12 12)`} />
          ))}
        </g>
      </svg>
      <style>{`
        .theme-toggle .tt-core { transform-origin: 12px 12px; transform: scale(0.6); transition: transform 400ms var(--ease-out); }
        .theme-toggle .tt-mask { transform: translate(12px, -12px); transition: transform 400ms var(--ease-out); }
        .theme-toggle .tt-rays { transform-origin: 12px 12px; transition: opacity 250ms var(--ease-out), transform 400ms var(--ease-out); }
        [data-theme="dark"] .theme-toggle .tt-core { transform: scale(1); }
        [data-theme="dark"] .theme-toggle .tt-mask { transform: translate(0, 0); }
        [data-theme="dark"] .theme-toggle .tt-rays { opacity: 0; transform: rotate(-45deg) scale(0.5); }
        @media (prefers-reduced-motion: reduce) {
          .theme-toggle .tt-core, .theme-toggle .tt-mask, .theme-toggle .tt-rays { transition: opacity 150ms ease; }
        }
      `}</style>
    </button>
  );
}
