import type { Line, StyledSpan } from "../renderer/interface.js";
import type { RenderCtx } from "./types.js";

/**
 * Parses inline markdown formatting (bold, italic, code spans) into StyledSpans.
 */
export function parseInlineMarkdown(text: string): StyledSpan[] {
  const spans: StyledSpan[] = [];
  let i = 0;

  while (i < text.length) {
    // 1. Inline code: `code`
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end !== -1) {
        spans.push({
          text: text.slice(i + 1, end),
          style: "md.code",
        });
        i = end + 1;
        continue;
      }
    }

    // 2. Bold: **text**
    if (text.startsWith("**", i)) {
      const end = text.indexOf("**", i + 2);
      if (end !== -1) {
        spans.push({
          text: text.slice(i + 2, end),
          style: "md.bold",
        });
        i = end + 2;
        continue;
      }
    }

    // 3. Italic: *text*
    if (text[i] === "*" && !text.startsWith("**", i)) {
      const end = text.indexOf("*", i + 1);
      if (end !== -1) {
        spans.push({
          text: text.slice(i + 1, end),
          style: "md.italic",
        });
        i = end + 1;
        continue;
      }
    }

    // Plain text chunk
    let nextSpecial = text.length;
    for (const marker of ["`", "**", "*"]) {
      const idx = text.indexOf(marker, i);
      if (idx !== -1 && idx < nextSpecial) {
        nextSpecial = idx;
      }
    }

    if (nextSpecial === i) {
      spans.push({ text: text.slice(i, i + 1) });
      i++;
      continue;
    }

    spans.push({
      text: text.slice(i, nextSpecial),
    });
    i = nextSpecial;
  }

  return spans.filter((s) => s.text.length > 0);
}

/**
 * Renders Markdown content into structured TUI Lines with syntax and layout styles.
 */
export function renderMarkdown(content: string, _ctx?: RenderCtx): Line[] {
  if (!content) return [];
  const rawLines = content.split("\n");
  const result: Line[] = [];

  let inCodeBlock = false;
  let codeBlockLang = "";

  for (const rawLine of rawLines) {
    const line = rawLine.replace(/\r$/, "");

    // Code block delimiters
    if (line.startsWith("```")) {
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeBlockLang = line.slice(3).trim();
        result.push([
          {
            text: `╭── ${codeBlockLang || "code"} `,
            style: "border",
          },
        ]);
      } else {
        inCodeBlock = false;
        result.push([{ text: "╰──────", style: "border" }]);
      }
      continue;
    }

    if (inCodeBlock) {
      result.push([
        { text: "│ ", style: "border" },
        { text: line, style: "md.code" },
      ]);
      continue;
    }

    // Headings
    if (line.startsWith("# ")) {
      result.push([{ text: line.slice(2), style: "md.heading1" }]);
      continue;
    }
    if (line.startsWith("## ")) {
      result.push([{ text: line.slice(3), style: "md.heading2" }]);
      continue;
    }
    if (line.startsWith("### ")) {
      result.push([{ text: line.slice(4), style: "md.heading3" }]);
      continue;
    }

    // Blockquote
    if (line.startsWith("> ")) {
      result.push([
        { text: "│ ", style: "border" },
        { text: line.slice(2), style: "md.quote" },
      ]);
      continue;
    }

    // Unordered List
    if (line.startsWith("- ") || line.startsWith("* ")) {
      result.push([
        { text: "  • ", style: "md.listMarker" },
        ...parseInlineMarkdown(line.slice(2)),
      ]);
      continue;
    }

    // Horizontal Rule
    if (line === "---" || line === "***") {
      result.push([{ text: "──────────", style: "md.hr" }]);
      continue;
    }

    // Normal paragraph line
    if (line.trim().length === 0) {
      result.push([]);
    } else {
      result.push(parseInlineMarkdown(line));
    }
  }

  return result;
}
