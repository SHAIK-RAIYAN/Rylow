import { site } from "@/lib/site";

/** Structured data for search and answer engines: the app itself and the site around it. */
export function JsonLd() {
  const data = [
    {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: site.name,
      description: site.description,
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
    },
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: site.name,
      url: site.url,
    },
  ];
  return (
    <script
      type="application/ld+json"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: static JSON built from site facts
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\u003c") }}
    />
  );
}
