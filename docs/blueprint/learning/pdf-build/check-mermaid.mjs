// Usage: node check-mermaid.mjs <rootDir> <out.html>
// Extracts every ```mermaid block from Markdown files and builds a page that parses each one with mermaid.parse().
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [, , root, out] = process.argv;
const files = [];
(function walk(d) {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) { if (n !== "raw" && n !== "node_modules") walk(p); }
    else if (n.endsWith(".md")) files.push(p);
  }
})(root);
const blocks = [];
for (const f of files) {
  const lines = readFileSync(f, "utf8").split(/\r?\n/);
  let inside = false, start = 0, buf = [];
  lines.forEach((l, i) => {
    if (!inside && /^\s*```mermaid\s*$/.test(l)) { inside = true; start = i + 1; buf = []; }
    else if (inside && /^\s*```\s*$/.test(l)) { inside = false; blocks.push({ id: `${relative(root, f)}:${start}`, text: buf.join("\n") }); }
    else if (inside) buf.push(l);
  });
}
const src = pathToFileURL(join(here, "node_modules/mermaid/dist/mermaid.min.js")).href;
writeFileSync(out, `<!doctype html><meta charset="utf-8"><body><pre id="r"></pre>
<script src="${src}"></script><script>
const B = ${JSON.stringify(blocks)};
mermaid.initialize({ startOnLoad: false });
(async () => { const res = [];
  for (const b of B) { try { await mermaid.parse(b.text); } catch (e) { res.push("FAIL " + b.id + " :: " + String(e && e.message || e).split("\\n").slice(0,3).join(" | ")); } }
  document.getElementById("r").textContent = "TOTAL " + B.length + "\\n" + (res.join("\\n") || "ALL OK");
  document.body.setAttribute("data-done","1"); })();
</script>`);
console.log(`${blocks.length} mermaid blocks from ${files.length} files`);
