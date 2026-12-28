// After `next build`: static export writes metadata images without an extension
// (out/opengraph-image), which GitHub Pages serves as application/octet-stream and some
// social crawlers then reject. Rename them to .png and point every page at the new name.
import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const OUT = path.resolve("out");
const NAMES = new Set(["opengraph-image", "twitter-image"]);
let renamed = 0;
let rewritten = 0;

async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full);
    else if (NAMES.has(entry.name)) {
      await rename(full, `${full}.png`);
      renamed++;
    } else if (/\.(html|txt)$/.test(entry.name)) {
      const text = await readFile(full, "utf8");
      const next = text.replace(/\/(opengraph-image|twitter-image)\?/g, "/$1.png?");
      if (next !== text) {
        await writeFile(full, next);
        rewritten++;
      }
    }
  }
}

await walk(OUT);
console.log(`og-ext: renamed ${renamed} images, updated ${rewritten} files`);
