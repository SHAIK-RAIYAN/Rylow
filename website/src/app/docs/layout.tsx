import type { ReactNode } from "react";
import { DocsSidebar } from "@/components/docs/sidebar";

/** Docs shell: the sidebar persists across docs pages; only the article transitions. */
export default function DocsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="container-page grid gap-x-10 pt-6 pb-24 md:grid-cols-[12.5rem_minmax(0,1fr)] md:pt-10">
      <DocsSidebar />
      {children}
    </div>
  );
}
