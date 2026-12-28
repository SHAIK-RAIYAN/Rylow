import type { Metadata } from "next";
import Link from "next/link";
import { Page } from "@/components/motion/page";
import { DOC_GROUPS, DOCS, docHref } from "@/data/docs";

export const metadata: Metadata = {
  title: "Docs",
  description: "Install Rylow, pick a model and learn the commands, modes and keys.",
  alternates: { canonical: "/docs/" },
};

export default function DocsIndex() {
  return (
    <Page className="min-w-0 pt-6 md:pt-0">
      <h1 className="text-[2.25rem] leading-tight font-semibold tracking-[-0.02em] text-ink">Docs</h1>
      <p className="mt-3 max-w-xl text-lead text-ink-2 max-sm:text-body">
        Everything Rylow does, in short pages. New here? Start with <Link href={docHref("install")} className="text-ink underline decoration-line-strong underline-offset-[3px] hover:decoration-ink">Install</Link>.
      </p>
      <div className="mt-12 grid gap-10 sm:grid-cols-2">
        {DOC_GROUPS.map((group) => (
          <section key={group} aria-label={group}>
            <h2 className="text-[13px] font-medium text-ink-3">{group}</h2>
            <ul className="mt-3 border-t border-line">
              {DOCS.filter((d) => d.group === group).map((d) => (
                <li key={d.slug} className="border-b border-line">
                  <Link href={docHref(d.slug)} className="group block py-3.5">
                    <span className="text-[15px] font-medium text-ink">{d.title}</span>
                    <span className="mt-0.5 block text-[14px] text-ink-3 transition-colors group-hover:text-ink-2">{d.summary}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Page>
  );
}
