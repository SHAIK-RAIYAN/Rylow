# Rylow website

The site for [Rylow](https://github.com/SHAIK-RAIYAN/Rylow): Next.js (static export), Tailwind CSS,
Motion, Locomotive Scroll, cmdk and MDX. It lives outside the npm workspaces, so it never affects the
CLI build, tests or package.

```bash
cd website
npm install
npm run dev        # http://localhost:3000
npm run build      # static site in out/
```

The live site is https://rylow.vercel.app, deployed by Vercel (project root `website/`).
Other domains on the project (such as `rylow.raiyan.app`) redirect there (`vercel.json`), so search
engines index one address.
`.github/workflows/website.yml` builds the site on every pull request that touches it.

Build-time settings, all optional:

- `NEXT_PUBLIC_SITE_URL`: the canonical URL (default `https://rylow.vercel.app`).
- `NEXT_PUBLIC_BASE_PATH`: a sub-path such as `/Rylow`, if the host serves the site from one.
- `NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION`, `NEXT_PUBLIC_BING_SITE_VERIFICATION`: the meta tag tokens
  from Google Search Console and Bing Webmaster Tools (set them in Vercel's environment variables).

## How it is put together

- `src/app/`: pages (home, docs, about), metadata and Open Graph images, `sitemap.xml`, `robots.txt`,
  the web app manifest, and `llms.txt` / `llms-full.txt` for answer engines. Structured data
  (schema.org) is in `src/components/seo/`; the "R." icons are in `public/`.
- `src/components/world/`: the home page's background, a pixel-art valley raymarched in one WebGL2
  fragment shader at low resolution. The scroll moves the camera; sections set the sky through
  their `data-world` attribute. Without WebGL2, or on a software GPU, the page keeps its own
  illustrated landscapes (`src/components/landscape/`).
- `src/components/home/`: the home sections. The session stage plays real Rylow terminal frames
  (`src/data/frames/`) as you scroll.
- `src/content/docs/`: the docs, in MDX.
- `video/`: the trailer and quick-start films (HyperFrames projects built from real recordings).

## Scripts

- `scripts/stats.mjs` (runs before `build`): fetches the package's real npm download counts. If
  the fetch fails the numbers are hidden, never invented.
- `scripts/og-ext.mjs`, `scripts/rsc-flat.mjs` (run after `build`): fix-ups for static hosting
  (image extensions, flat prefetch files).
- `scripts/frames.mjs`: imports terminal frames captured from the CLI into `src/data/frames/`.
- `scripts/landscape.mjs`: generates the ridge paths for the illustrated landscape.
