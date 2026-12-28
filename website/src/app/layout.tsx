
import { GeistMono } from "geist/font/mono";
import { GeistPixelSquare } from "geist/font/pixel/square";
import { GeistSans } from "geist/font/sans";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import "@/components/icons/icons.css";
import "@/styles/transitions.css";
import "@/components/terminal/terminal.css";
import { DevAgentation } from "@/components/dev/dev-agentation";
import { Footer } from "@/components/layout/footer";
import { Navbar } from "@/components/layout/navbar";
import { BlockWipe } from "@/components/motion/block-wipe";
import { SmoothScroll } from "@/components/motion/smooth-scroll";
import { CommandPaletteHost } from "@/components/palette/palette-host";
import { JsonLd } from "@/components/seo/json-ld";
import { ThemeScript } from "@/components/theme/theme-script";
import { site } from "@/lib/site";

export const metadata: Metadata = {
  metadataBase: new URL(`${site.url}/`),
  title: {
    default: "Rylow · The AI coding agent for your terminal",
    template: "%s · Rylow",
  },
  description: site.description,
  applicationName: site.name,
  authors: [{ name: site.author, url: site.repo }],
  keywords: [
    "AI coding agent",
    "terminal",
    "CLI",
    "open source",
    "local models",
    "Ollama",
    "OpenRouter",
    "coding assistant",
  ],
  // The "R." mark (public/): SVG for current browsers, .ico for the rest, PNG for iOS home screens.
  icons: {
    icon: [
      { url: `${site.basePath}/icon.svg`, type: "image/svg+xml" },
      { url: `${site.basePath}/favicon.ico`, sizes: "48x48" },
    ],
    apple: { url: `${site.basePath}/apple-icon.png`, sizes: "180x180" },
  },
  alternates: { canonical: "/" },
  // Ownership tokens from Google Search Console and Bing Webmaster Tools, set at build time.
  verification: {
    google: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION || undefined,
    other: process.env.NEXT_PUBLIC_BING_SITE_VERIFICATION
      ? { "msvalidate.01": process.env.NEXT_PUBLIC_BING_SITE_VERIFICATION }
      : undefined,
  },
  openGraph: {
    type: "website",
    siteName: site.name,
    title: "Rylow · The AI coding agent for your terminal",
    description: site.shortDescription,
    url: "/",
  },
  twitter: {
    card: "summary_large_image",
    title: "Rylow · The AI coding agent for your terminal",
    description: site.shortDescription,
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#09090b" },
  ],
  colorScheme: "dark light",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${GeistSans.variable} ${GeistMono.variable} ${GeistPixelSquare.variable}`}
    >
      <head>
        <ThemeScript />
        <JsonLd />
      </head>
      <body className="relative isolate min-h-dvh">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-ink focus:px-3 focus:py-2 focus:text-ink-inverse"
        >
          Skip to content
        </a>
        <SmoothScroll>
          <Navbar />
          <div id="main">{children}</div>
          <Footer />
          <CommandPaletteHost />
        </SmoothScroll>
        <BlockWipe />
        <DevAgentation />
      </body>
    </html>
  );
}
