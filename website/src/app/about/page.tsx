import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { IconArrowUpRight } from "@/components/icons";
import { Page } from "@/components/motion/page";
import { Reveal, Words } from "@/components/motion/reveal";
import { site } from "@/lib/site";

export const metadata: Metadata = {
  title: "About",
  description: "Why Rylow exists, what it believes and who makes it.",
  alternates: { canonical: "/about/" },
};

const BELIEFS = [
  {
    title: "You stay in charge.",
    text: "Rylow shows every edit and command before it runs, and /undo puts your files back.",
  },
  {
    title: "Any model, no lock-in.",
    text: "Free, local or your own key. Switch mid-chat. Small models get extra help to stay on track.",
  },
  {
    title: "Your code stays yours.",
    text: "No account and no usage data. With a local model, nothing leaves your machine.",
  },
  {
    title: "Honest about what works.",
    text: "Rylow is in alpha. What has and has not been tested is written down, in the open.",
  },
];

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
      <Reveal as="h1" className="reveal-words max-w-3xl text-display font-semibold tracking-[-0.035em] text-ink max-sm:text-[2.5rem]">
        <Words text="A coding agent you can trust with your code." />
      </Reveal>
      <Reveal as="p" className="reveal mt-6 max-w-xl text-lead text-ink-2 max-sm:text-body" delay={200}>
        Rylow started with a simple question: what if an AI agent in your terminal asked before it acted,
        worked with <span className="text-ink">any model</span>, and was <span className="text-ink">open to read</span>?
      </Reveal>

      <section aria-labelledby="beliefs" className="mt-24">
        <h2 id="beliefs" className="text-[13px] font-medium text-ink-3">What Rylow believes</h2>
        <ul className="mt-4 border-t border-line">
          {BELIEFS.map((b, i) => (
            <Reveal as="li" key={b.title} className="reveal grid gap-x-8 gap-y-1 border-b border-line py-6 sm:grid-cols-[16rem_1fr]" delay={i * 70}>
              <span className="text-[17px] font-medium text-ink">{b.title}</span>
              <span className="text-[15.5px] text-ink-2">{b.text}</span>
            </Reveal>
          ))}
        </ul>
      </section>

      <section aria-labelledby="who" className="mt-24 grid gap-10 sm:grid-cols-2">
        <div>
          <h2 id="who" className="text-[13px] font-medium text-ink-3">Who makes it</h2>
          <p className="mt-4 text-[15.5px] leading-relaxed text-ink-2">
            Rylow is made by <span className="text-ink">{site.author}</span>, in the open on{" "}
            <Ext href={site.repo}>GitHub</Ext>. Issues and pull requests are welcome, and{" "}
            <Ext href={`${site.repo}/blob/main/CONTRIBUTING.md`}>the contributing guide</Ext> says how to start.
          </p>
        </div>
        <div>
          <h2 className="text-[13px] font-medium text-ink-3">How this site was made</h2>
          <p className="mt-4 text-[15.5px] leading-relaxed text-ink-2">
            Every terminal on this site is <span className="text-ink">real Rylow output</span>, captured from the CLI
            and drawn in the browser, not a screenshot or a mock-up. Built with Next.js, GSAP, Motion and Tailwind, set
            in Geist.
          </p>
        </div>
      </section>

      <section aria-labelledby="license" className="mt-24 max-w-2xl">
        <h2 id="license" className="text-[13px] font-medium text-ink-3">License and credits</h2>
        <p className="mt-4 text-[15.5px] leading-relaxed text-ink-2">
          Rylow is free software under the <span className="text-ink">{site.license}</span>: use it, study it, change
          it and share it. If you share a changed version, or run one as a service, share its source too.
        </p>
        <p className="mt-4 text-[15.5px] leading-relaxed text-ink-2">
          Theme colors come from the projects that publish them, such as Catppuccin, Dracula, Nord and Rosé Pine.
          Provider logos are from Simple Icons. Product names and logos belong to their owners.{" "}
          <Link href="/docs/" className="text-ink underline decoration-line-strong underline-offset-[3px] hover:decoration-ink">
            Read the docs
          </Link>
          .
        </p>
      </section>
    </Page>
  );
}
