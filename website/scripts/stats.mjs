// Before `next build`: fetch the package's real npm numbers so the static page ships them:
// last week's downloads and every day since the package was created (for the curve). The browser
// refreshes both live (src/lib/use-downloads.ts). On failure the values are null and the page hides
// them until the live fetch succeeds; no number is ever invented.
import { writeFile } from "node:fs/promises";

const PKG = "@rylow-ai/cli";
const get = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
};
let weekly = null;
let range = null;
let daily = null;
try {
  const w = await get(`https://api.npmjs.org/downloads/point/last-week/${PKG}`);
  if (typeof w.downloads === "number") {
    weekly = w.downloads;
    range = `${w.start}..${w.end}`;
  }
  const meta = await get(`https://registry.npmjs.org/${PKG}`);
  const since = meta.time.created.slice(0, 10);
  const d = await get(`https://api.npmjs.org/downloads/range/${since}:${w.end}/${PKG}`);
  daily = d.downloads.map((x) => [x.day, x.downloads]);
} catch (e) {
  console.warn(`stats: ${e.message}`);
}
await writeFile(new URL("../src/data/stats.json", import.meta.url), `${JSON.stringify({ weekly, range, daily })}\n`);
console.log(`stats: weekly ${weekly ?? "unavailable"}${range ? ` (${range})` : ""}, ${daily ? `${daily.length} days` : "no daily data"}`);
