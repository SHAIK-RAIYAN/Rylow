import { asset } from "@/lib/site";

/**
 * The page's background pattern: a faint topographic contour field (scripts/topo.mjs), not a
 * grid. Drawn once as a CSS mask in the pattern ink, faded towards the edges and the middle of
 * the reading column, fixed so it never repaints on scroll.
 */
export function Background() {
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      <div
        className="absolute inset-0"
        style={{
          backgroundColor: "var(--pattern-ink)",
          WebkitMaskImage: `url(${asset("/patterns/topo.svg")})`,
          maskImage: `url(${asset("/patterns/topo.svg")})`,
          WebkitMaskSize: "cover",
          maskSize: "cover",
          WebkitMaskPosition: "center",
          maskPosition: "center",
        }}
      />
      {/* Fade: clear behind the reading column, stronger at the sides, gone at the foot. */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(ellipse 34rem 46% at 50% 34%, var(--bg) 10%, transparent 90%), linear-gradient(to bottom, transparent 60%, var(--bg) 100%)",
        }}
      />
    </div>
  );
}
