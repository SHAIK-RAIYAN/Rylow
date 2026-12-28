import { PixelWordmark } from "@/components/brand/logo";
import { IconArrowUpRight, IconGitHub } from "@/components/icons";
import { InstallBox } from "@/components/install/install-box";
import { Reveal } from "@/components/motion/reveal";
import { site } from "@/lib/site";
import { SectionHead } from "./section-head";

/** Open source, then the close: one new fact each (taste: the close never repeats the ask). */
export function OpenSourceSection() {
  return (
    <>
      <section aria-labelledby="open-source" className="py-28 max-sm:py-20">
        <SectionHead id="open-source" title="Yours to read, change and share.">
          Rylow is open source under the <span className="text-ink">AGPL-3.0</span>. Read the code, open an issue,
          or send a pull request. It gets better with every one.
        </SectionHead>
        <Reveal className="reveal mt-10 flex flex-wrap gap-3" delay={200}>
          <a
            href={site.repo}
            target="_blank"
            rel="noreferrer"
            className="group pressable inline-flex h-10 items-center gap-2 rounded-xl bg-ink px-4 text-[14.5px] font-medium text-ink-inverse transition-opacity hover:opacity-90"
          >
            <IconGitHub size={16} />
            Read the code
          </a>
          <a
            href={`${site.repo}/blob/main/CONTRIBUTING.md`}
            target="_blank"
            rel="noreferrer"
            className="group pressable inline-flex h-10 items-center gap-1.5 rounded-xl px-4 text-[14.5px] font-medium text-ink shadow-[0_0_0_1px_var(--line-strong)] transition-colors hover:bg-bg-hover"
          >
            How to contribute
            <IconArrowUpRight size={13} className="text-ink-3" />
          </a>
        </Reveal>
      </section>

      <section aria-labelledby="close" className="pt-16 pb-8">
        <Reveal className="reveal">
          <PixelWordmark className="h-auto w-full max-w-[40rem] text-ink" />
        </Reveal>
        <h2 id="close" className="mt-12 text-headline font-semibold tracking-[-0.03em] max-sm:text-[2rem]">
          Open a terminal. <span className="text-ink-3">Type</span> <code className="font-mono text-[0.9em]">rylow</code>
          <span className="text-ink-3">.</span>
        </h2>
        <div className="mt-8">
          <InstallBox compact build={false} />
        </div>
      </section>
    </>
  );
}
