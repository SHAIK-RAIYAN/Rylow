import createMDX from "@next/mdx";
import type { NextConfig } from "next";

// The site is a static export (GitHub Pages). NEXT_PUBLIC_BASE_PATH is set by the deploy
// workflow when the site is served from a sub-path such as /Rylow; locally it is empty.
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

const nextConfig: NextConfig = {
  output: "export",
  basePath: basePath || undefined,
  trailingSlash: true,
  pageExtensions: ["ts", "tsx", "md", "mdx"],
  // Images are pre-optimised at build time (scripts/images.mjs); no runtime optimiser exists.
  images: { unoptimized: true },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

const withMDX = createMDX({});

export default withMDX(nextConfig);
