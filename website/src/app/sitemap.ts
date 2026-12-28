import type { MetadataRoute } from "next";
import { DOCS, docHref } from "@/data/docs";
import { site } from "@/lib/site";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  const page = (path: string, priority: number) => ({ url: `${site.url}${path}`, changeFrequency: "weekly" as const, priority });
  return [page("/", 1), page("/docs/", 0.8), page("/about/", 0.5), ...DOCS.map((d) => page(docHref(d.slug), 0.7))];
}
