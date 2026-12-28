import { PixelWordmarkPrint } from "@/components/brand/logo";
import { IconArrowUpRight, IconGitHub, IconNpm } from "@/components/icons";
import { CopyButton } from "@/components/install/copy-button";
import { Reveal, Words } from "@/components/motion/reveal";
import { site } from "@/lib/site";

/**
 * The close: the CLI's own wordmark at full width, one new fact (it's open source), and the one
 * command to run. One line, not the install box again.
 */
export function Close() {
  return (
    <section data-world="dawn" aria-labelledby="close" className="pt-36 max-sm:pt-24">
      <Reveal className="px-host" margin="-20% 0px">
        <PixelWordmarkPrint className="h-auto w-full text-ink" />
      </Reveal>
      <div className="mt-14 grid items-end gap-x-12 gap-y-8 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Reveal as="h2" id="close" className="reveal-words text-headline leading-[1.05] font-semibold tracking-[-0.02em] text-ink max-sm:text-[2rem]">
          <Words text="Open a terminal." end={false} />{" "}
          <span className="text-ink-3">
            <Words text="Type" start={3} end={false} />
          </span>{" "}
          <Words text="rylow." start={4} />
        </Reveal>
        <Reveal as="p" className="reveal max-w-sm text-[15.5px] leading-relaxed text-ink-2" delay={320}>
          Open source under the <span className="text-ink">{site.license}</span>. Read every line, change what you like,
          send it back.
        </Reveal>
      </div>
      <Reveal className="reveal-row mt-10 flex flex-wrap items-center gap-3">
        <div className="close-cmd group flex h-12 items-center gap-3 rounded-xl pr-1.5 pl-4 font-mono text-[14.5px]">
          <span className="text-ink-3" aria-hidden="true">
            $
          </span>
          <span className="text-ink">npx</span>
          <span className="-ml-1.5 text-violet">@rylow-ai/cli</span>
          <CopyButton text="npx @rylow-ai/cli" />
        </div>
        <a
          href={site.repo}
          target="_blank"
          rel="noreferrer"
          className="group pressable inline-flex h-12 items-center gap-2 rounded-xl px-4 text-[14.5px] font-medium text-ink transition-colors hover:bg-bg-hover"
        >
          <IconGitHub size={16} />
          Read the code
          <IconArrowUpRight size={13} className="text-ink-3" />
        </a>
        <a
          href={site.npm}
          target="_blank"
          rel="noreferrer"
          className="group pressable inline-flex h-12 items-center gap-2 rounded-xl px-4 text-[14.5px] font-medium text-ink transition-colors hover:bg-bg-hover"
        >
          <IconNpm size={16} />
          npm package
          <IconArrowUpRight size={13} className="text-ink-3" />
        </a>
      </Reveal>
    </section>
  );
}
