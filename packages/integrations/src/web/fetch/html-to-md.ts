/**
 * In-house HTML to Markdown converter.
 * Strips scripts, styles, and non-content tags; preserves headings, links,
 * lists, code blocks, blockquotes, and text formatting.
 * Normative reference: docs/blueprint/integrations/GITHUB_VERCEL_WEB.md §4
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Decodes entities in one pass, so "&amp;lt;" becomes "&lt;" and not "<". */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code =
        body[1] === "x" || body[1] === "X"
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      if (
        !Number.isFinite(code) ||
        code < 0 ||
        code > 0x10ffff ||
        (code >= 0xd800 && code <= 0xdfff)
      ) {
        return "�";
      }
      return String.fromCodePoint(code);
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/**
 * Removes whole elements (tag, content, end tag) with plain string search, so the cost stays
 * linear even when end tags are missing. An unclosed element is dropped to the end of the input.
 */
function removeElements(html: string, names: string[]): string {
  let out = html;
  for (const name of names) {
    const lower = out.toLowerCase();
    const open = new RegExp(`<${name}(?=[\\s/>])`, "g");
    const closeTag = `</${name}`;
    let result = "";
    let pos = 0;
    for (;;) {
      open.lastIndex = pos;
      const m = open.exec(lower);
      if (!m) {
        result += out.slice(pos);
        break;
      }
      result += out.slice(pos, m.index);
      const end = lower.indexOf(closeTag, m.index);
      if (end === -1) break;
      const gt = lower.indexOf(">", end);
      pos = gt === -1 ? out.length : gt + 1;
    }
    out = result;
  }
  return out;
}

/** header and footer inside article or main carry content (titles, bylines); keep those. */
function protectArticleHeaders(html: string): string {
  return html.replace(/<(article|main)\b[^>]*>[\s\S]{0,200000}?<\/\1>/gi, (block) =>
    block.replace(/<(\/?)(header|footer)\b/gi, "<$1div"),
  );
}

function resolveHref(href: string, base: string | undefined): string | undefined {
  const trimmed = decodeHtmlEntities(href.trim());
  if (/^\s*(javascript|vbscript|data):/i.test(trimmed)) return undefined;
  if (!base) return trimmed;
  try {
    return new URL(trimmed, base).toString();
  } catch {
    return trimmed;
  }
}

export interface HtmlToMarkdownOptions {
  /** Page address, used to resolve relative links. */
  baseUrl?: string | undefined;
  /** Plain text: no Markdown marks, link targets dropped. */
  plain?: boolean | undefined;
}

// Lazy bodies are bounded so a missing end tag cannot make the scan quadratic.
const INLINE = "{0,5000}?";
const BLOCK = "{0,50000}?";

export function htmlToMarkdown(html: string, options: HtmlToMarkdownOptions = {}): string {
  if (!html) return "";
  const plain = options.plain === true;
  html = html.split(String.fromCharCode(0)).join("");
  const kept: string[] = [];
  const keep = (s: string): string => {
    kept.push(s);
    return `${kept.length - 1}`;
  };

  // 1. Strip comments (an unclosed one hides the rest, as browsers do)
  let text = removeElements(html.replace(/<!--[\s\S]*?-->/g, "").replace(/<!--[\s\S]*$/, ""), [
    "script",
    "style",
    "noscript",
    "svg",
    "iframe",
    "template",
    "nav",
    "aside",
  ]);
  text = removeElements(protectArticleHeaders(text), ["header", "footer"]);

  // 2. Code blocks go to placeholders so later steps cannot touch their markup or entities.
  text = text.replace(
    new RegExp(
      `<pre\\b[^>]*>\\s*(?:<code(?:\\s+class=["'](?:language-)?([a-zA-Z0-9_-]+)["'])?[^>]*>)?([\\s\\S]${BLOCK})(?:<\\/code>\\s*)?<\\/pre>`,
      "gi",
    ),
    (_, lang: string | undefined, body: string) => {
      const code = decodeHtmlEntities(body.replace(/<[^>]+>/g, "")).trim();
      return keep(`\n\n\`\`\`${plain ? "" : (lang ?? "")}\n${code}\n\`\`\`\n\n`);
    },
  );
  text = text.replace(new RegExp(`<code\\b[^>]*>([\\s\\S]${INLINE})<\\/code>`, "gi"), (_, body) => {
    const code = decodeHtmlEntities(String(body).replace(/<[^>]+>/g, ""));
    return keep(plain ? code : `\`${code}\``);
  });

  // 3. Headings
  for (let level = 1; level <= 6; level++) {
    const mark = plain ? "" : `${"#".repeat(level)} `;
    text = text.replace(
      new RegExp(`<h${level}\\b[^>]*>([\\s\\S]${INLINE})<\\/h${level}>`, "gi"),
      (_, c) => `\n\n${mark}${String(c).trim()}\n\n`,
    );
  }

  // 4. Bold, italics, links
  if (!plain) {
    text = text.replace(
      new RegExp(`<(strong|b)\\b[^>]*>([\\s\\S]${INLINE})<\\/\\1>`, "gi"),
      "**$2**",
    );
    text = text.replace(new RegExp(`<(em|i)\\b[^>]*>([\\s\\S]${INLINE})<\\/\\1>`, "gi"), "*$2*");
  }
  text = text.replace(
    new RegExp(`<a\\b[^>]*?href=["']([^"']+)["'][^>]*>([\\s\\S]${INLINE})<\\/a>`, "gi"),
    (_, href: string, label: string) => {
      const cleanLabel = label.replace(/<[^>]+>/g, "").trim();
      const target = resolveHref(href, options.baseUrl);
      if (!target) return cleanLabel;
      if (plain) return cleanLabel;
      if (!cleanLabel) return target;
      return `[${cleanLabel}](${target})`;
    },
  );

  // 5. Blockquotes
  text = text.replace(
    new RegExp(`<blockquote\\b[^>]*>([\\s\\S]${BLOCK})<\\/blockquote>`, "gi"),
    (_, content: string) => {
      const inner = content.replace(/<[^>]+>/g, "").trim();
      const quoted = inner
        .split("\n")
        .map((l) => `> ${l.trim()}`)
        .join("\n");
      return `\n\n${quoted}\n\n`;
    },
  );

  // 6. Lists, paragraphs, breaks. Open tags alone mark the break, so a missing end tag is harmless.
  text = text.replace(/<li\b[^>]*>/gi, "\n- ").replace(/<\/li\s*>/gi, "");
  text = text.replace(/<\/?(p|div|tr|table|ul|ol|section|article|main)\b[^>]*>/gi, "\n\n");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<hr\s*\/?>/gi, "\n\n---\n\n");

  // 7. Strip all other remaining HTML tags, then decode entities once
  text = text.replace(/<[^>]+>/g, "");
  text = decodeHtmlEntities(text);

  // 8. Put the code back
  text = text.replace(/(\d+)/g, (_, i) => kept[Number(i)] ?? "");

  // Normalize whitespace: collapse multiple blank lines into at most two
  const lines = text.split("\n").map((line) => line.trimEnd());
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
