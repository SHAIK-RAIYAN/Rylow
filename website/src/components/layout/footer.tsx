import Link from "next/link";
import { LogoMark } from "@/components/brand/logo";
import { Landscape } from "@/components/landscape/landscape";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { site } from "@/lib/site";

const COLUMNS = [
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
 */
export function Footer() {
  return (
    <footer className="relative mt-24 overflow-hidden">
      <div className="container-page grid gap-10 pt-16 pb-12 sm:grid-cols-[1.4fr_repeat(3,1fr)]">
        <div className="flex flex-col gap-4">
          <Link href="/" className="inline-flex w-fit items-center gap-2 text-ink" aria-label="Rylow home">
            <LogoMark className="size-6" />
            <span className="text-[15px] font-semibold tracking-[-0.02em]">Rylow</span>
          </Link>
          <p className="max-w-[16rem] text-[13.5px] leading-relaxed text-ink-3">
            The AI coding agent for your terminal. Free, local, or your own key.
          </p>
          <div className="flex items-center gap-2 text-[12.5px] text-ink-3">
            <ThemeToggle className="-ml-1.5" />
            <span>Day or night</span>
          </div>
        </div>
        {COLUMNS.map((c) => (
          <nav key={c.title} aria-label={c.title}>
            <p className="text-[13px] font-medium text-ink">{c.title}</p>
            <ul className="mt-3 flex flex-col gap-2">
              {c.links.map((l) => (
                <li key={l.label}>
                  {"external" in l ? (
                    <a href={l.href} target="_blank" rel="noreferrer" className="text-[13.5px] text-ink-3 transition-colors hover:text-ink">
                      {l.label}
                    </a>
                  ) : (
                    <Link href={l.href} className="text-[13.5px] text-ink-3 transition-colors hover:text-ink">
                      {l.label}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>

      <div className="container-page flex flex-wrap items-center justify-between gap-2 pb-8 text-[12px] text-ink-3">
        <p>
          © {new Date().getFullYear()} {site.author}. Released under the {site.license}.
        </p>
        <p>Product names and logos are trademarks of their owners.</p>
      </div>

      {/* The landscape, faded into the page at its top edge. */}
      <div
        className="relative h-[clamp(240px,34vw,460px)] w-full"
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
