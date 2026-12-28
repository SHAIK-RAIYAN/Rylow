import Link from "next/link";
import { LogoMark } from "@/components/brand/logo";
import { Landscape } from "@/components/landscape/landscape";
import { Reveal, Words } from "@/components/motion/reveal";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { type FooterColumn, FooterNav } from "./footer-nav";
import { site } from "@/lib/site";

const COLUMNS: FooterColumn[] = [
  {
    title: "Product",
    links: [
      { label: "Docs", href: "/docs/" },
      { label: "Install", href: "/docs/install/" },
      { label: "Models", href: "/docs/models/" },
      { label: "Commands", href: "/docs/commands/" },
    ],
  },
  {
    title: "Project",
    links: [
      { label: "About", href: "/about/" },
      { label: "GitHub", href: site.repo, external: true },
      { label: "npm", href: site.npm, external: true },
      { label: "Contributing", href: `${site.repo}/blob/main/CONTRIBUTING.md`, external: true },
    ],
  },
  {
    title: "Trust",
    links: [
      { label: "Security", href: "/docs/security/" },
      { label: "License", href: `${site.repo}/blob/main/LICENSE`, external: true },
      { label: "Report a problem", href: `${site.repo}/issues`, external: true },
    ],
  },
];

/**
 * The footer: links on the page ground, then the site's landscape across the full width. It is
 * day in the light theme and night in the dark theme; switching the theme plays the change
 * (sun sets behind the range, stars come out, the cabin window lights). The toggle sits here too.
 * Coming into view, every word of the footer rises in, one after another.
 */
export function Footer() {
  const tag = "The AI coding agent for your terminal. Free, local, or your own key.";
  const tagWords = tag.split(" ").length;
  const linkWords = COLUMNS.reduce((n, c) => n + c.title.split(" ").length + c.links.reduce((m, l) => m + l.label.split(" ").length, 0), 0);
  const legal = `© ${new Date().getFullYear()} ${site.author}. Released under the ${site.license}.`;
  return (
    <footer data-world="dawn" className="relative mt-24 overflow-hidden">
      <Reveal className="reveal-words footer-words" margin="-8% 0px">
        <div className="container-page flex flex-col gap-10 pt-16 pb-12 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-4">
            <Link href="/" className="inline-flex w-fit items-center gap-2 text-ink" aria-label="Rylow home">
              <LogoMark className="size-6" />
              <span className="text-[15px] font-semibold tracking-[-0.02em]">
                <Words text="Rylow" />
              </span>
            </Link>
            <p className="max-w-[16rem] text-[13.5px] leading-relaxed text-ink-3">
              <Words text={tag} start={1} />
            </p>
            <div className="flex items-center gap-2 text-[12.5px] text-ink-3">
              <ThemeToggle className="-ml-1.5" />
              <span>
                <Words text="Day or night" start={1 + tagWords} />
              </span>
            </div>
          </div>
          {/* The three link columns as one group, on the right. */}
          <FooterNav columns={COLUMNS} start={4 + tagWords} className="grid grid-cols-3 gap-x-12 gap-y-8 max-sm:gap-x-6" />
        </div>

        <div className="container-page flex flex-wrap items-center justify-between gap-2 pb-8 text-[12px] text-ink-3">
          <p>
            <Words text={legal} start={4 + tagWords + linkWords} />
          </p>
        </div>
      </Reveal>

      {/* The landscape, faded into the page at its top edge. */}
      <div
        data-world="dawn"
        className="footer-landscape relative h-[clamp(240px,34vw,460px)] w-full"
        style={{
          maskImage: "linear-gradient(to bottom, transparent, #000 30%)",
          WebkitMaskImage: "linear-gradient(to bottom, transparent, #000 30%)",
        }}
      >
        <Landscape variant="footer" className="absolute inset-0" />
      </div>
    </footer>
  );
}
