// The final "R." mark (rylow-site/logos/final): a pixel R in the ink colour and one violet
// cursor pixel. Inline so it follows the theme through currentColor.
const R = "M4 6H20V18H16V22H20V26H12V18H8V26H4ZM8 10V14H16V10Z";
const DOT = "M24 22H28V26H24Z";

export function LogoMark({ className = "", title }: { className?: string; title?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      className={className}
      shapeRendering="crispEdges"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <path fill="currentColor" fillRule="evenodd" d={R} />
      <path className="logo-dot" fill="var(--violet)" d={DOT} />
    </svg>
  );
}

/** Mark plus the name. The name stays selectable text, set from the visible edge of the mark. */
export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-[7px] ${className}`}>
      <LogoMark className="size-[22px] shrink-0" />
      <span className="text-[16px] font-semibold leading-none tracking-[-0.02em]">Rylow</span>
    </span>
  );
}

// "RYLOW." in the mark's own pixel letters (4-unit pixels, 5 rows), for display moments.
export const LETTERS =
  "M0 0h16v4h-16zM0 4h4v4h-4zM12 4h4v4h-4zM0 8h16v4h-16zM0 12h4v4h-4zM8 12h4v4h-4zM0 16h4v4h-4zM8 16h8v4h-8z" +
  "M20 0h4v4h-4zM36 0h4v4h-4zM20 4h8v4h-8zM32 4h8v4h-8zM24 8h12v4h-12zM28 12h4v4h-4zM28 16h4v4h-4z" +
  "M44 0h4v4h-4zM44 4h4v4h-4zM44 8h4v4h-4zM44 12h4v4h-4zM44 16h16v4h-16z" +
  "M64 0h16v4h-16zM64 4h4v4h-4zM76 4h4v4h-4zM64 8h4v4h-4zM76 8h4v4h-4zM64 12h4v4h-4zM76 12h4v4h-4zM64 16h16v4h-16z" +
  "M84 0h4v4h-4zM100 0h4v4h-4zM84 4h4v4h-4zM100 4h4v4h-4zM84 8h4v4h-4zM92 8h4v4h-4zM100 8h4v4h-4zM84 12h20v4h-20zM88 16h4v4h-4zM96 16h4v4h-4z";

export function PixelWordmark({ className = "", title = "Rylow" }: { className?: string; title?: string }) {
  return (
    <svg viewBox="0 0 112 20" className={className} shapeRendering="crispEdges" role="img" aria-label={title}>
      <path fill="currentColor" d={LETTERS} />
      <path fill="var(--violet)" d="M108 16h4v4h-4z" />
    </svg>
  );
}
