import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { IconArrowUpRight } from "@/components/icons";
import { Beliefs } from "@/components/about/beliefs";
import { Page } from "@/components/motion/page";
import { Reveal, Words } from "@/components/motion/reveal";
import { site } from "@/lib/site";

export const metadata: Metadata = {
  title: "About",
  description: "Why Rylow exists, what it believes and who makes it.",
  alternates: { canonical: "/about/" },
};


function Ext({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="group inline-flex items-center gap-1 text-ink underline decoration-line-strong underline-offset-[3px] transition-colors hover:decoration-ink">
      {children}
      <IconArrowUpRight size={12} className="text-ink-3" />
    </a>
  );
}

export default function About() {
  return (
    <Page className="container-page pt-20 pb-32 max-sm:pt-12">
      <Reveal as="h1" className="reveal-words max-w-3xl text-display font-semibold tracking-[-0.02em] text-ink max-sm:text-[2.5rem]">
        <Words text="A coding agent that you own and trust." />
      </Reveal>
      <Reveal as="p" className="reveal mt-6 max-w-xl text-lead text-ink-2 max-sm:text-body" delay={200}>
        Rylow works with <span className="text-ink">any model</span> you choose, free, local or your own key, and every
        line of it is <span className="text-ink">open to read</span>. No account, no lock-in: it runs where you run it.
      </Reveal>

      <Beliefs />

      <section aria-labelledby="who" className="mt-24 max-w-2xl">
        <div>
          <Reveal as="h2" id="who" className="reveal text-[13px] font-medium text-ink-3">
            Who makes it
          </Reveal>
          <Reveal as="p" className="reveal mt-4 text-[15.5px] leading-relaxed text-ink-2" delay={120}>
            Rylow is made by <span className="text-ink">{site.author}</span>, in the open on{" "}
            <Ext href={site.repo}>GitHub</Ext>. Issues and pull requests are welcome, and{" "}
            <Ext href={`${site.repo}/blob/main/CONTRIBUTING.md`}>the contributing guide</Ext> says how to start.
          </Reveal>
        </div>
      </section>

      <section aria-labelledby="license" className="mt-24 max-w-2xl">
        <Reveal as="h2" id="license" className="reveal text-[13px] font-medium text-ink-3">
          License and credits
        </Reveal>
        <Reveal as="p" className="reveal mt-4 text-[15.5px] leading-relaxed text-ink-2" delay={120}>
          Rylow is free software under the <span className="text-ink">{site.license}</span>: use it, study it, change
          it and share it. If you share a changed version, or run one as a service, share its source too.
        </Reveal>
        <Reveal as="p" className="reveal mt-4 text-[15.5px] leading-relaxed text-ink-2" delay={220}>
          Theme colors come from the projects that publish them, such as Catppuccin, Dracula, Nord and Rosé Pine.
          Provider logos are from Simple Icons. Product names and logos belong to their owners.{" "}
          <Link href="/docs/" className="text-ink underline decoration-line-strong underline-offset-[3px] hover:decoration-ink">
            Read the docs
          </Link>
          .
        </Reveal>
      </section>
    </Page>
  );
}
