import { site } from "@/lib/site";

/** Structured data for search and answer engines: the app itself and the site around it. */
export function JsonLd() {
  const data = [
    {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: site.name,
      alternateName: site.alternateNames,
      description: site.description,
      image: `${site.url}/icon-512.png`,
      applicationCategory: "DeveloperApplication",
      operatingSystem: "Windows, macOS, Linux",
      softwareRequirements: `Node.js ${site.node} or newer`,
      license: `https://spdx.org/licenses/${site.license}.html`,
      url: site.url,
      downloadUrl: site.npm,
      installUrl: `${site.url}/docs/install/`,
      codeRepository: site.repo,
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      author: { "@type": "Person", name: site.author, url: "https://github.com/SHAIK-RAIYAN" },
      // The same app on npm and GitHub, so search engines treat them as one thing.
      sameAs: [site.npm, site.repo],
    },
    {
      // The site name Google shows above the result: the home page URL exactly as canonical.
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: site.name,
      alternateName: site.alternateNames,
      url: `${site.url}/`,
    },
  ];
  return <LdScript data={data} />;
}

/** A docs page as an article inside the docs, with its breadcrumb trail (Docs > Page). */
export function DocJsonLd({ title, summary, path }: { title: string; summary: string; path: string }) {
  const url = `${site.url}${path}`;
  const data = [
    {
      "@context": "https://schema.org",
      "@type": "TechArticle",
      headline: title,
      description: summary,
      url,
      mainEntityOfPage: url,
      inLanguage: "en",
      isPartOf: { "@type": "WebSite", name: site.name, url: site.url },
      about: { "@type": "SoftwareApplication", name: site.name, url: site.url },
      author: { "@type": "Person", name: site.author, url: "https://github.com/SHAIK-RAIYAN" },
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Docs", item: `${site.url}/docs/` },
        { "@type": "ListItem", position: 2, name: title, item: url },
      ],
    },
  ];
  return <LdScript data={data} />;
}

function LdScript({ data }: { data: unknown }) {
  return (
    <script
      type="application/ld+json"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: static JSON built from site facts
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\u003c") }}
    />
  );
}
