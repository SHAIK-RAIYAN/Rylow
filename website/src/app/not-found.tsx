import type { Metadata } from "next";
import Link from "next/link";
import { IconArrowRight } from "@/components/icons";

export const metadata: Metadata = { title: "Page not found", robots: { index: false } };

/** 404, said the way the CLI would say it: what happened, then where to go. */
export default function NotFound() {
  return (
    <main className="container-page flex min-h-[70dvh] flex-col justify-center py-24">
      <p className="font-mono text-[14px] text-ink-3">
        <span className="text-ink-3">$</span> <span className="text-ink">open</span> {"<this page>"}
      </p>
      <p className="mt-2 font-mono text-[14px] text-rose">✗ No such page.</p>
      <h1 className="mt-10 text-headline leading-[1.05] font-semibold tracking-[-0.035em] text-ink max-sm:text-[2rem]">
        That page isn’t here. <span className="text-ink-3">The rest of the site is.</span>
      </h1>
      <div className="mt-10 flex flex-wrap gap-3">
        <Link href="/" className="pressable inline-flex h-11 items-center gap-2 rounded-xl bg-ink px-4 text-[14.5px] font-medium text-ink-inverse transition-opacity hover:opacity-90">
          Home
        </Link>
        <Link href="/docs/" className="group pressable inline-flex h-11 items-center gap-1.5 rounded-xl px-4 text-[14.5px] font-medium text-ink shadow-[0_0_0_1px_var(--line-strong)] transition-colors hover:bg-bg-hover">
          Read the docs
          <IconArrowRight size={14} className="text-ink-3 transition-transform duration-200 group-hover:translate-x-0.5" />
        </Link>
      </div>
      <p className="mt-8 text-[13.5px] text-ink-3">
        Looking for something specific? Press <kbd className="rounded-[5px] border border-line px-1.5 font-mono text-[12px]">Ctrl K</kbd> to search.
      </p>
    </main>
  );
}
