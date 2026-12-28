import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Toc } from "@/components/docs/toc";
import { IconArrowRight } from "@/components/icons";
import { Page } from "@/components/motion/page";
import { DocJsonLd } from "@/components/seo/json-ld";
import { DOCS, docHref, docIndex } from "@/data/docs";

export const dynamicParams = false;

export function generateStaticParams() {
  return DOCS.map((d) => ({ slug: d.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const doc = DOCS[docIndex(slug)];
  if (!doc) return {};
  return {
    title: doc.title,
    description: doc.summary,
    alternates: { canonical: docHref(doc.slug) },
    openGraph: { title: `${doc.title} · Rylow docs`, description: doc.summary, url: docHref(doc.slug) },
  };
}

export default async function DocPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const i = docIndex(slug);
  if (i < 0) notFound();
  const doc = DOCS[i];
  const prev = DOCS[i - 1];
  const next = DOCS[i + 1];
  const { default: Content } = await import(`@/content/docs/${slug}.mdx`);

  return (
    <Page className="grid min-w-0 gap-x-10 pt-6 md:pt-0 xl:grid-cols-[minmax(0,1fr)_10.5rem]">
      <article className="min-w-0 max-w-[42rem]">
        <DocJsonLd title={doc.title} summary={doc.summary} path={docHref(doc.slug)} />
        <header>
          <p className="text-[13px] text-ink-3">{doc.group}</p>
          <h1 className="mt-2 text-[2.25rem] leading-tight font-semibold tracking-[-0.02em] text-ink">{doc.title}</h1>
          <p className="mt-3 text-lead text-ink-2 max-sm:text-body">{doc.summary}</p>
        </header>
        <div className="prose-docs mt-10">
          <Content />
        </div>

        <nav aria-label="Next and previous" className="mt-16 grid gap-3 border-t border-line pt-8 sm:grid-cols-2">
          {prev ? (
            <Link href={docHref(prev.slug)} className="group rounded-xl p-4 shadow-[0_0_0_1px_var(--line)] transition-colors hover:bg-bg-hover">
              <span className="text-[12.5px] text-ink-3">Previous</span>
              <span className="mt-1 block text-[15px] font-medium text-ink">{prev.title}</span>
            </Link>
          ) : (
            <span />
          )}
          {next && (
            <Link
              href={docHref(next.slug)}
              className="group rounded-xl p-4 text-right shadow-[0_0_0_1px_var(--line)] transition-colors hover:bg-bg-hover"
            >
              <span className="text-[12.5px] text-ink-3">Next</span>
              <span className="mt-1 flex items-center justify-end gap-1.5 text-[15px] font-medium text-ink">
                {next.title}
                <IconArrowRight size={14} className="text-ink-3 transition-transform duration-200 group-hover:translate-x-0.5" />
              </span>
            </Link>
          )}
        </nav>
      </article>
      <Toc sections={doc.sections} />
    </Page>
  );
}
