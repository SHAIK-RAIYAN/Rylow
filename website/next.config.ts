import createMDX from "@next/mdx";
import type { NextConfig } from "next";

// The site is a static export (deployed on Vercel at https://rylow.vercel.app). NEXT_PUBLIC_BASE_PATH
// serves it from a sub-path such as /Rylow if a host needs that; normally it is empty.
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

const nextConfig: NextConfig = {
  output: "export",
  basePath: basePath || undefined,
  trailingSlash: true,
  pageExtensions: ["ts", "tsx", "md", "mdx"],
  // A static export has no image optimiser; images ship as committed.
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

// Plugins are named by string so Turbopack can pass them to its MDX loader.
const withMDX = createMDX({ options: { remarkPlugins: [["remark-gfm", {}]] } });

export default withMDX(nextConfig);
