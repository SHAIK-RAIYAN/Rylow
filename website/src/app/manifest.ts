import type { MetadataRoute } from "next";
import { site } from "@/lib/site";

export const dynamic = "force-static";

/** Web app manifest: name, colours and icons for home screens and app launchers. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Rylow · The AI coding agent for your terminal",
    short_name: site.name,
    description: site.description,
    start_url: `${site.basePath}/`,
    scope: `${site.basePath}/`,
    display: "standalone",
    background_color: "#09090b",
    theme_color: "#09090b",
    icons: [
      { src: `${site.basePath}/icon-192.png`, sizes: "192x192", type: "image/png" },
      { src: `${site.basePath}/icon-512.png`, sizes: "512x512", type: "image/png" },
      { src: `${site.basePath}/icon-512.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
