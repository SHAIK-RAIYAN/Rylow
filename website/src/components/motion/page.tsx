import { type ReactNode, ViewTransition } from "react";

/**
 * Page transition: the old page leaves quickly (150ms fade + 2px blur), the new one arrives
 * with an 8px rise (Next.js view-transitions guide, page-slide distance from transitions.dev).
 * Lives in each page, not the layout, because layouts persist and never enter or exit.
 */
export function Page({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <ViewTransition enter="page-in" exit="page-out" default="none">
      <main className={className}>{children}</main>
    </ViewTransition>
  );
}
