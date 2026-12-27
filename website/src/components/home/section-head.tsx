import type { ReactNode } from "react";
import { Reveal, Words } from "@/components/motion/reveal";

/**
 * A section's heading and one line under it. The heading rises word by word (the page's one
 * heading reveal); the line follows with the plain fade-up. `id` anchors the section for the
 * command palette and deep links.
 */
export function SectionHead({
  id,
  title,
  children,
  className = "",
}: {
  id: string;
  title: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`max-w-2xl ${className}`}>
      <Reveal as="h2" className="reveal-words text-headline font-semibold tracking-[-0.03em] text-ink max-sm:text-[2rem]">
        <span id={id} className="relative -top-24 block" aria-hidden="true" />
        <Words text={title} />
      </Reveal>
      {children && (
        <Reveal as="p" className="reveal mt-4 text-lead text-ink-2 max-sm:text-body" delay={140}>
          {children}
        </Reveal>
      )}
    </div>
  );
}
