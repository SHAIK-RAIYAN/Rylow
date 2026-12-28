// One icon language for the whole site: lucide geometry (ISC) at 1.75px stroke, plus a small
// CSS micro-animation per icon that says what the icon does. Animations play on the hover or
// focus of the nearest `.group` (hover-capable pointers only) and are off under reduced motion.
import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 16, children, className = "", ...rest }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`icon shrink-0 ${className}`}
      {...rest}
    >
      {children}
    </svg>
  );
}

/** Arrow out of the page: nudges up-right, the way the link goes. */
export function IconArrowUpRight(p: IconProps) {
  return (
    <Svg {...p} className={`icon-nudge-ur ${p.className ?? ""}`}>
      <path d="M7 17 17 7" />
      <path d="M8 7h9v9" />
    </Svg>
  );
}

/** Arrow forward: slides right. */
export function IconArrowRight(p: IconProps) {
  return (
    <Svg {...p} className={`icon-nudge-r ${p.className ?? ""}`}>
      <path d="M5 12h14" />
      <path d="m13 6 6 6-6 6" />
    </Svg>
  );
}

/** Search: the lens tilts as if scanning. */
export function IconSearch(p: IconProps) {
  return (
    <Svg {...p} className={`icon-scan ${p.className ?? ""}`}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </Svg>
  );
}

/** Copy: the back sheet slides out from under the front one. */
export function IconCopy(p: IconProps) {
  return (
    <Svg {...p} className={`icon-copy ${p.className ?? ""}`}>
      <rect className="icon-copy-front" x="8" y="8" width="13" height="13" rx="2.5" />
      <path className="icon-copy-back" d="M16 8V5.5A2.5 2.5 0 0 0 13.5 3h-8A2.5 2.5 0 0 0 3 5.5v8A2.5 2.5 0 0 0 5.5 16H8" />
    </Svg>
  );
}

/** Check drawn with a stroke (pathLength=1 so CSS can draw it). */
export function IconCheck(p: IconProps) {
  return (
    <Svg {...p}>
      <path className="icon-check-path" pathLength={1} d="M4.5 12.5 9.5 17.5 19.5 6.5" />
    </Svg>
  );
}

/** Terminal: the cursor blinks on hover. */
export function IconTerminal(p: IconProps) {
  return (
    <Svg {...p} className={`icon-terminal ${p.className ?? ""}`}>
      <path d="m5 8 4 4-4 4" />
      <path className="icon-terminal-cursor" d="M12 16h7" />
    </Svg>
  );
}

/** Book (docs): the page turns slightly. */
export function IconBook(p: IconProps) {
  return (
    <Svg {...p} className={`icon-book ${p.className ?? ""}`}>
      <path d="M4 19.5V5a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2Z" />
      <path className="icon-book-page" d="M8 7h7M8 11h5" />
      <path d="M4 19.5A2 2 0 0 0 6 21.5h13" />
    </Svg>
  );
}

/** Play: shifts toward its point (stageshow: centre glyphs by eye). */
export function IconPlay(p: IconProps) {
  return (
    <Svg {...p} className={`icon-play ${p.className ?? ""}`}>
      <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z" fill="currentColor" />
    </Svg>
  );
}

export function IconPause(p: IconProps) {
  return (
    <Svg {...p}>
      <rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none" />
      <rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconVolume({ muted, ...p }: IconProps & { muted?: boolean }) {
  return (
    <Svg {...p}>
      <path d="M11 5 6 9H3v6h3l5 4V5Z" fill="currentColor" />
      {muted ? (
        <>
          <path d="m16 9 5 6" />
          <path d="m21 9-5 6" />
        </>
      ) : (
        <>
          <path d="M15.5 8.5a5 5 0 0 1 0 7" />
          <path d="M18.5 5.5a9 9 0 0 1 0 13" />
        </>
      )}
    </Svg>
  );
}

/** GitHub mark (simple-icons, CC0). Filled; it is a logo, not a line icon. */
export function IconGitHub({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" className={`shrink-0 ${className}`}>
      <path
        fill="currentColor"
        d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.2c-3.3.7-4-1.4-4-1.4-.6-1.4-1.4-1.8-1.4-1.8-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.7-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.2.5-2.3 1.3-3.1-.2-.4-.6-1.6 0-3.2 0 0 1-.3 3.4 1.2a11.5 11.5 0 0 1 6 0C17.3 4.6 18.3 5 18.3 5c.7 1.6.2 2.8.1 3.2.8.8 1.3 1.9 1.3 3.1 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .3"
      />
    </svg>
  );
}

/** Menu ↔ close: the same three lines rotate into a cross. */
export function IconMenu({ open, size = 18 }: { open: boolean; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" className="icon-menu" data-open={open}>
      <g stroke="currentColor" strokeWidth={1.75} strokeLinecap="round">
        <line className="icon-menu-top" x1="4" y1="7" x2="20" y2="7" />
        <line className="icon-menu-mid" x1="4" y1="12" x2="20" y2="12" />
        <line className="icon-menu-bot" x1="4" y1="17" x2="20" y2="17" />
      </g>
    </svg>
  );
}

/** npm's mark (Simple Icons, CC0). */
export function IconNpm({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" className={`shrink-0 ${className}`}>
      <path fill="currentColor" d="M1.763 0C.786 0 0 .786 0 1.763v20.474C0 23.214.786 24 1.763 24h20.474c.977 0 1.763-.786 1.763-1.763V1.763C24 .786 23.214 0 22.237 0zM5.13 5.323l13.837.019-.009 13.836h-3.464l.01-10.382h-3.456L12.04 19.17H5.113z" />
    </svg>
  );
}
