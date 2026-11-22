/**
 * In-house HTML to Markdown converter.
 * Strips scripts, styles, and non-content tags; preserves headings, links,
 * lists, code blocks, blockquotes, and text formatting.
 * Normative reference: docs/blueprint/integrations/GITHUB_VERCEL_WEB.md §4
 */

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, code) => {
      const num = Number.parseInt(code, 10);
      return Number.isNaN(num) ? "" : String.fromCharCode(num);
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => {
      const num = Number.parseInt(code, 16);
      return Number.isNaN(num) ? "" : String.fromCharCode(num);
    });
}

export function htmlToMarkdown(html: string): string {
  if (!html) return "";

  // 1. Strip comments
  let text = html.replace(/<!--[\s\S]*?-->/g, "");

  // 2. Strip scripts, styles, noscript, svg, iframes, templates, and navigation boilerplate
  text = text.replace(
    /<(script|style|noscript|svg|iframe|template|nav|header|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi,
    "",
  );

  // 3. Extract code blocks with potential language: <pre><code class="language-xyz">...</code></pre>
  text = text.replace(
    /<pre\b[^>]*><code(?:\s+class=["'](?:language-)?([a-zA-Z0-9_-]+)["'])?[^>]*>([\s\S]*?)<\/code><\/pre>/gi,
    (_, lang, codeContent) => {
      const decoded = decodeHtmlEntities(codeContent).trim();
      const language = lang ? lang.trim() : "";
      return `\n\n\`\`\`${language}\n${decoded}\n\`\`\`\n\n`;
    },
  );

  // Plain <pre>...</pre>
  text = text.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, codeContent) => {
    const decoded = decodeHtmlEntities(codeContent).trim();
    return `\n\n\`\`\`\n${decoded}\n\`\`\`\n\n`;
  });

  // Inline <code>...</code>
  text = text.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, codeContent) => {
    const decoded = decodeHtmlEntities(codeContent);
    return `\`${decoded}\``;
  });

  // Headings h1..h6
  text = text.replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, (_, c) => `\n\n# ${c.trim()}\n\n`);
  text = text.replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, (_, c) => `\n\n## ${c.trim()}\n\n`);
  text = text.replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, (_, c) => `\n\n### ${c.trim()}\n\n`);
  text = text.replace(/<h4\b[^>]*>([\s\S]*?)<\/h4>/gi, (_, c) => `\n\n#### ${c.trim()}\n\n`);
  text = text.replace(/<h5\b[^>]*>([\s\S]*?)<\/h5>/gi, (_, c) => `\n\n##### ${c.trim()}\n\n`);
  text = text.replace(/<h6\b[^>]*>([\s\S]*?)<\/h6>/gi, (_, c) => `\n\n###### ${c.trim()}\n\n`);

  // Bold & Italics
  text = text.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, "**$2**");
  text = text.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, "*$2*");

  // Links: <a href="...">text</a>
  text = text.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
    const cleanLabel = label.replace(/<[^>]+>/g, "").trim();
    if (!cleanLabel) return href;
    return `[${cleanLabel}](${href})`;
  });

  // Blockquotes
  text = text.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, content) => {
    const lines = content.trim().split("\n");
    const quoted = lines.map((l: string) => `> ${l.trim()}`).join("\n");
    return `\n\n${quoted}\n\n`;
  });

  // Lists: <li>...</li>
  text = text.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, item) => {
    const cleanItem = item.trim();
    return `\n- ${cleanItem}`;
  });

  // Paragraphs & breaks
  text = text.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, "\n\n$1\n\n");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<hr\s*\/?>/gi, "\n\n---\n\n");

  // Strip all other remaining HTML tags
  text = text.replace(/<[^>]+>/g, "");

  // Decode entities
  text = decodeHtmlEntities(text);

  // Normalize whitespace: collapse multiple blank lines into at most two
  const lines = text.split("\n").map((line) => line.trimEnd());
  let normalized = lines.join("\n");
  normalized = normalized.replace(/\n{3,}/g, "\n\n");

  return normalized.trim();
}
