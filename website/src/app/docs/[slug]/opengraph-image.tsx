import { DOCS, docIndex } from "@/data/docs";
import { ogImage, ogSize } from "@/lib/og";

export const dynamic = "force-static";
export const alt = "Rylow docs";
export const size = ogSize;
export const contentType = "image/png";

export function generateStaticParams() {
  return DOCS.map((d) => ({ slug: d.slug }));
}

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const doc = DOCS[docIndex(slug)];
  return ogImage({ title: doc ? doc.title : "Docs", subtitle: doc ? doc.summary : "Rylow docs" });
}
