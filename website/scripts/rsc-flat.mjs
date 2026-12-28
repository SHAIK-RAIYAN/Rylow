// After `next build`: static export writes segment prefetch data as nested folders
// (about/__next.about/__PAGE__.txt) while the client requests a flat name
// (about/__next.about.__PAGE__.txt). Without the flat copy every prefetch is a 404 and links fall
// back to full page loads. Write the flat copy beside each folder.
import { copyFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const OUT = path.resolve("out");
let n = 0;

function flatten(base, dir, parts) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) flatten(base, full, [...parts, entry]);
    else {
      copyFileSync(full, path.join(base, [...parts, entry].join(".")));
      n++;
    }
  }
}

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (!statSync(full).isDirectory()) continue;
    if (entry.startsWith("__next.")) flatten(dir, full, [entry]);
    else walk(full);
  }
}

walk(OUT);
console.log(`rsc-flat: wrote ${n} flat prefetch files`);
