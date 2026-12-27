# Rylow website

The site for [Rylow](https://github.com/SHAIK-RAIYAN/Rylow): Next.js (static export), Tailwind CSS,
GSAP, Motion, Locomotive Scroll and cmdk. It lives outside the npm workspaces, so it never affects the
CLI build, tests or package.

```bash
cd website
npm install
npm run dev        # http://localhost:3000
npm run build      # static site in out/
```

`NEXT_PUBLIC_BASE_PATH` (for example `/Rylow`) and `NEXT_PUBLIC_SITE_URL` set the sub-path and the
canonical URL for a deployment.
