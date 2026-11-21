// Usage: node build-pdf.mjs <input.md> <output.html> [extra.md ...]
// Converts Markdown to a print-ready HTML (TOC, Mermaid rendered locally). Edge then prints it to PDF.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Marked } from "marked";

const here = dirname(fileURLToPath(import.meta.url));
const [, , input, output, ...extras] = process.argv;
let md = readFileSync(input, "utf8");
for (const e of extras) md += "\n\n" + readFileSync(e, "utf8");

const slugCounts = new Map();
const slug = (t) => {
  let s = t.toLowerCase().replace(/<[^>]+>/g, "").replace(/[^\p{L}\p{N}\s-]/gu, "").trim().replace(/\s+/g, "-") || "section";
  const n = slugCounts.get(s) ?? 0; slugCounts.set(s, n + 1);
  return n ? `${s}-${n}` : s;
};
const toc = [];
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const marked = new Marked({
  gfm: true,
  renderer: {
    heading({ tokens, depth }) {
      const text = this.parser.parseInline(tokens);
      const id = slug(text);
      if (depth <= 3) toc.push({ depth, text, id });
      return `<h${depth} id="${id}">${text}</h${depth}>\n`;
    },
    code({ text, lang }) {
      if ((lang || "").trim() === "mermaid") return `<pre class="mermaid">${esc(text)}</pre>\n`;
      return `<pre><code class="language-${esc(lang || "")}">${esc(text)}</code></pre>\n`;
    },
  },
});
const body = marked.parse(md);
const tocHtml = toc
  .filter((t) => t.depth >= 1 && t.depth <= 3)
  .map((t) => `<li class="toc-${t.depth}"><a href="#${t.id}">${t.text}</a></li>`)
  .join("\n");
const mermaidSrc = pathToFileURL(join(here, "node_modules/mermaid/dist/mermaid.min.js")).href;

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Rylow Learning Guide</title>
<style>
@page { size: A4; margin: 18mm 16mm 20mm 16mm;
  @bottom-center { content: "Rylow Learning Guide — page " counter(page) " of " counter(pages); font: 9pt system-ui, sans-serif; color: #666; } }
body { font: 10.5pt/1.5 "Segoe UI", system-ui, -apple-system, sans-serif; color: #1b1b1f; }
h1 { font-size: 20pt; border-bottom: 2px solid #4b3fd1; padding-bottom: 4px; page-break-before: always; }
h1:first-of-type { page-break-before: avoid; }
h2 { font-size: 15pt; color: #2d2a7a; margin-top: 1.4em; page-break-after: avoid; }
h3 { font-size: 12pt; color: #333; page-break-after: avoid; }
h4 { font-size: 11pt; page-break-after: avoid; }
code { font: 9pt/1.4 Consolas, "Cascadia Mono", monospace; background: #f3f3f7; padding: 0 2px; border-radius: 3px; }
pre { background: #f6f6fa; border: 1px solid #e1e1ea; border-radius: 6px; padding: 8px 10px; white-space: pre-wrap; word-break: break-word; page-break-inside: avoid; }
pre code { background: none; padding: 0; }
pre.mermaid { background: #fff; text-align: center; border: none; }
table { border-collapse: collapse; width: 100%; font-size: 9pt; margin: 8px 0; page-break-inside: auto; }
th, td { border: 1px solid #d5d5e0; padding: 3px 6px; vertical-align: top; text-align: left; }
th { background: #eeeef8; }
tr { page-break-inside: avoid; }
blockquote { border-left: 3px solid #4b3fd1; margin: 8px 0; padding: 2px 10px; color: #444; background: #fafaff; }
a { color: #3b30c4; text-decoration: none; }
.cover { text-align: center; padding-top: 30vh; page-break-after: always; }
.cover h1 { border: none; font-size: 32pt; page-break-before: avoid; }
nav.toc { page-break-after: always; }
nav.toc ul { list-style: none; padding-left: 0; }
.toc-1 { font-weight: 600; margin-top: 6px; } .toc-2 { padding-left: 14px; } .toc-3 { padding-left: 28px; font-size: 9pt; color: #444; }
</style></head><body>
<div class="cover"><h1 id="cover">Rylow Learning Guide</h1><p>From terminals to multi-agent coding harnesses</p><p>Blueprint research date: 2026-11-15</p></div>
<nav class="toc"><h2 id="toc">Table of contents</h2><ul>${tocHtml}</ul></nav>
${body}
<script src="${mermaidSrc}"></script>
<script>
  mermaid.initialize({ startOnLoad: false, theme: "neutral", securityLevel: "strict" });
  mermaid.run({ querySelector: "pre.mermaid" })
    .catch((e) => { console.error(e); })
    .finally(() => { document.body.setAttribute("data-mermaid-done", "1"); });
</script>
</body></html>`;
writeFileSync(output, html);
console.log(`wrote ${output}: ${toc.length} headings, ${(html.length / 1024).toFixed(0)} KiB`);
