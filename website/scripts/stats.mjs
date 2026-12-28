// Before `next build`: fetch last week's npm downloads so the static page ships a real number.
// The browser refreshes it live (src/lib/use-downloads.ts). On failure the file records null and
// the page hides the line until the live fetch succeeds; no number is ever invented.
import { writeFile } from "node:fs/promises";

const PKG = "@rylow-ai/cli";
let weekly = null;
let range = null;
try {
  const res = await fetch(`https://api.npmjs.org/downloads/point/last-week/${PKG}`, { signal: AbortSignal.timeout(8000) });
  if (res.ok) {
    const d = await res.json();
    if (typeof d.downloads === "number") {
      weekly = d.downloads;
      range = `${d.start}..${d.end}`;
    }
  }
} catch {}
await writeFile(new URL("../src/data/stats.json", import.meta.url), `${JSON.stringify({ weekly, range }, null, 2)}\n`);
console.log(`stats: weekly downloads ${weekly ?? "unavailable"}${range ? ` (${range})` : ""}`);
