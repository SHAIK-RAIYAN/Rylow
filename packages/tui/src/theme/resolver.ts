import type { Line, StyledSpan } from "../renderer/interface.js";
import { toAscii } from "./ascii.js";
import { formatAnsiClose, formatAnsiOpen } from "./palette.js";
import { getTheme } from "./themes/index.js";
import type { Theme, TokenName, TokenStyle } from "./tokens.js";

export interface ThemeResolverOptions {
  theme?: Theme | string | undefined;
  colorDepth?: 0 | 4 | 8 | 24 | undefined;
  unicode?: "full" | "basic" | "ascii" | undefined;
}

/**
 * Resolves semantic token styles into ANSI escape sequences based on terminal capabilities
 * and handles Unicode to ASCII degradation.
 */
export class ThemeResolver {
  private theme: Theme;
  private colorDepth: 0 | 4 | 8 | 24;
  private unicode: "full" | "basic" | "ascii";

  constructor(options: ThemeResolverOptions = {}) {
    this.theme =
      typeof options.theme === "string"
        ? getTheme(options.theme)
        : (options.theme ?? getTheme("rylow-dark"));
    this.colorDepth = options.colorDepth ?? 24;
    this.unicode = options.unicode ?? "full";
  }

  getColorDepth(): 0 | 4 | 8 | 24 {
    return this.colorDepth;
  }

  setColorDepth(depth: 0 | 4 | 8 | 24): void {
    this.colorDepth = depth;
  }

  getUnicodeMode(): "full" | "basic" | "ascii" {
    return this.unicode;
  }

  setUnicodeMode(mode: "full" | "basic" | "ascii"): void {
    this.unicode = mode;
  }

  getTheme(): Theme {
    return this.theme;
  }

  setTheme(theme: Theme | string): void {
    this.theme = typeof theme === "string" ? getTheme(theme) : theme;
  }

  /**
   * Resolves a token name (e.g. "tool.running") into a TokenStyle object.
   */
  resolveStyle(styleRef?: string): TokenStyle | null {
    if (!styleRef) return null;

    // Check theme token
    const token = this.theme.tokens[styleRef as TokenName];
    if (token) return token;

    // Check ansi16 override if colorDepth <= 4
    if (this.colorDepth <= 4 && this.theme.ansi16) {
      const a16 = this.theme.ansi16[styleRef as TokenName];
      if (a16) return a16;
    }

    // Fallbacks for core status and prompt tokens so text is never invisible
    if (styleRef === "error" || styleRef === "tool.error") return { fg: "red", bold: true };
    if (styleRef === "warning" || styleRef === "status.segment.ctx.warn")
      return { fg: "yellow", bold: true };
    if (
      styleRef === "success" ||
      styleRef === "tool.success" ||
      styleRef === "status.segment.ctx.ok"
    )
      return { fg: "green", bold: true };
    if (styleRef === "prompt.symbol") return { fg: "cyan", bold: true };
    if (styleRef === "prompt.cursor") return { inverse: true };
    if (styleRef === "prompt.placeholder") return { dim: true };
    if (styleRef === "border") return { dim: true };

    return null;
  }

  /**
   * Formats a text span with ANSI escape sequences and ASCII replacements.
   */
  formatText(text: string, styleRef?: string): string {
    if (!text) return "";

    const cleanText = this.unicode === "ascii" ? toAscii(text) : text;
    const style = this.resolveStyle(styleRef);

    if (!style) {
      return cleanText;
    }

    const open = formatAnsiOpen(style, this.colorDepth, this.theme.palette);
    const close = formatAnsiClose(style, this.colorDepth);

    if (!open && !close) {
      return cleanText;
    }

    return `${open}${cleanText}${close}`;
  }

  /**
   * Formats a StyledSpan.
   */
  formatSpan(span: StyledSpan): string {
    return this.formatText(span.text, span.style);
  }

  /**
   * Formats an entire Line of StyledSpans into a single rendered string.
   */
  formatLine(line: Line): string {
    return line.map((span) => this.formatSpan(span)).join("");
  }
}
