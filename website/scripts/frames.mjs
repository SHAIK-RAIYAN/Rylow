// Imports real Rylow TUI frames captured from the CLI (a headless xterm driving the real
// InteractiveApp with a scripted model) into src/data/frames/. Keeps only the colour runs per
// row; the plain-text copy the capture also writes is dropped.
// Usage: node scripts/frames.mjs <capture-dir>
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const src = process.argv[2];
if (!src) {
  console.error("usage: node scripts/frames.mjs <capture-dir>");
  process.exit(2);
}
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/data/frames");
mkdirSync(out, { recursive: true });

let total = 0;
for (const file of readdirSync(src).filter((f) => f.endsWith(".json"))) {
  const data = JSON.parse(readFileSync(path.join(src, file), "utf8"));
  const slim = {};
  for (const [name, frame] of Object.entries(data)) {
    slim[name] = { cols: frame.cols, rows: frame.rows, lines: frame.lines };
  }
  const json = JSON.stringify(slim);
  writeFileSync(path.join(out, file), json);
  total += json.length;
  console.log(`${file}: ${Object.keys(slim).join(", ")} (${(json.length / 1024).toFixed(1)} KB)`);
}
console.log(`total ${(total / 1024).toFixed(1)} KB`);
