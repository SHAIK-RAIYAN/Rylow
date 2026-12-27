import { stringWidth } from "../components/utils.js";
import type { Line, StyledSpan } from "../renderer/interface.js";
import { toAscii } from "./ascii.js";
import { formatAnsiClose, formatAnsiOpen, resolveColorRgb } from "./palette.js";
import { getTheme } from "./themes/index.js";
import type { Theme, TokenName, TokenStyle } from "./tokens.js";

const OSC8_OPEN = `${String.fromCharCode(27)}]8;;`;
/** Most distinct style refs one resolver remembers. */
const STYLE_CACHE_MAX = 2048;
const OSC8_ST = `${String.fromCharCode(27)}${String.fromCharCode(92)}`;

export interface FormatLineOptions {
  /** Token whose `bg` fills the whole row. */
  bg?: string | undefined;
  /** Pad the row with background-colored spaces up to this many columns. */
  fillWidth?: number | undefined;
}

export interface ThemeResolverOptions {
  theme?: Theme | string | undefined;
  colorDepth?: 0 | 4 | 8 | 24 | undefined;
  unicode?: "full" | "basic" | "ascii" | undefined;
  /** At color depth 0, still emit bold/underline/inverse (NO_COLOR on a real TTY). */
  attributes?: boolean | undefined;
  /** Emit OSC 8 hyperlinks for spans that carry a `link` (default off). */
  hyperlinks?: boolean | undefined;
}

/**
 * Resolves semantic token styles into ANSI escape sequences based on terminal capabilities
 * and handles Unicode to ASCII degradation.
 */
export class ThemeResolver {
  private theme: Theme;
  private colorDepth: 0 | 4 | 8 | 24;
  private unicode: "full" | "basic" | "ascii";
  private attributes: boolean;
  private hyperlinks: boolean;
  /** resolveStyle results for the current theme and color depth (cleared when either changes). */
  private readonly styleCache = new Map<string, TokenStyle | null>();

  constructor(options: ThemeResolverOptions = {}) {
    this.theme =
      typeof options.theme === "string"
        ? getTheme(options.theme)
        : (options.theme ?? getTheme("rylow-dark"));
    this.colorDepth = options.colorDepth ?? 24;
    this.unicode = options.unicode ?? "full";
    this.attributes = options.attributes ?? false;
    this.hyperlinks = options.hyperlinks ?? false;
  }

  getColorDepth(): 0 | 4 | 8 | 24 {
    return this.colorDepth;
  }

  setColorDepth(depth: 0 | 4 | 8 | 24): void {
    if (depth !== this.colorDepth) this.styleCache.clear();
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
    this.styleCache.clear();
  }

  /**
   * Resolves a token name (e.g. "tool.running") into a TokenStyle object.
   * A style may combine tokens as "a+b" (later tokens win), which is how a
   * span gets a foreground token and a background token at once.
   */
  resolveStyle(styleRef?: string): TokenStyle | null {
    if (!styleRef) return null;
    const cached = this.styleCache.get(styleRef);
    if (cached !== undefined) return cached;
    const style = this.resolveUncached(styleRef);
    // Motion refs ("mix:...@n/m") vary per frame but come from a small set; the cap
    // keeps an unusual caller from growing the map without bound.
    if (this.styleCache.size >= STYLE_CACHE_MAX) this.styleCache.clear();
    this.styleCache.set(styleRef, style);
    return style;
  }

  private resolveUncached(styleRef: string): TokenStyle | null {
    if (styleRef.includes("+")) {
      let merged: TokenStyle | null = null;
      for (const part of styleRef.split("+")) {
        const one = this.resolveSingle(part);
        if (one) merged = { ...(merged ?? {}), ...one };
      }
      return merged;
    }
    return this.resolveSingle(styleRef);
  }

  private resolveSingle(styleRef: string): TokenStyle | null {
    // Motion styles: "mix:a>b@n/m" (colour n/m of the way from token a to token b) and
    // "fade:s@n/m" (style s drawn n/m of the way from the background to its colour).
    if (styleRef.startsWith("mix:") || styleRef.startsWith("fade:")) {
      return this.resolveMotion(styleRef);
    }
    // Literal colors (the theme picker's swatches): "fg=#rrggbb" and "bg=#rrggbb".
    if (styleRef.startsWith("fg=")) return { fg: styleRef.slice(3) };
    if (styleRef.startsWith("bg=")) return { bg: styleRef.slice(3) };
    // At 16 colors or fewer the theme's ansi16 override wins: hex tokens
    // quantize badly to the 16 ANSI slots, so a theme names ANSI colors itself.
    if (this.colorDepth <= 4 && this.theme.ansi16) {
      const a16 = this.theme.ansi16[styleRef as TokenName];
      if (a16) return a16;
    }

    if (this.colorDepth === 8 && this.theme.ansi256) {
      const a256 = this.theme.ansi256[styleRef as TokenName];
      if (a256) return a256;
    }

    const token = this.theme.tokens[styleRef as TokenName];
    if (token) return token;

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
    if (styleRef === "text.bold") return { bold: true };
    if (styleRef === "prompt.placeholder") return { dim: true };
    if (styleRef === "border" || styleRef === "border.default") return { dim: true };

    return null;
  }

  private fgRgb(style: TokenStyle | null): { r: number; g: number; b: number } | null {
    return style?.fg ? resolveColorRgb(style.fg, this.theme.palette) : null;
  }

  private resolveMotion(ref: string): TokenStyle | null {
    const m = /^(mix|fade):(.+)@(\d+)\/(\d+)$/.exec(ref);
    if (!m) return null;
    const level = Math.min(1, Math.max(0, Number(m[3]) / Math.max(1, Number(m[4]))));
    const hex = (c: { r: number; g: number; b: number }): string =>
      `#${[c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
    const lerp = (
      a: { r: number; g: number; b: number },
      b: { r: number; g: number; b: number },
    ): string =>
      hex({
        r: a.r + (b.r - a.r) * level,
        g: a.g + (b.g - a.g) * level,
        b: a.b + (b.b - a.b) * level,
      });
    if (m[1] === "mix") {
      const [from, to] = (m[2] as string).split(">");
      const a = this.resolveStyle(from);
      const b = this.resolveStyle(to);
      const ca = this.fgRgb(a);
      const cb = this.fgRgb(b);
      if (!ca || !cb) return b ?? a;
      return { ...(b ?? {}), fg: lerp(ca, cb) };
    }
    const base =
      this.resolveStyle((m[2] as string).replace(/~/g, "+")) ?? this.resolveStyle("text");
    const fg = this.fgRgb(base) ?? this.fgRgb(this.resolveStyle("text"));
    const bgStyle = this.resolveStyle("bg");
    const bg = bgStyle?.bg ? resolveColorRgb(bgStyle.bg, this.theme.palette) : null;
    if (!base || !fg || !bg) return base;
    return { ...base, fg: lerp(bg, fg) };
  }

  /**
   * Formats a text span with ANSI escape sequences and ASCII replacements.
   * With `keepBg`, the closing sequence leaves the background alone (the row
   * background stays active for what follows).
   */
  formatText(text: string, styleRef?: string, keepBg?: string, restoreBg = true): string {
    if (!text) return "";

    const cleanText = this.unicode === "ascii" ? toAscii(text) : text;
    const style = this.resolveStyle(styleRef);

    if (!style) {
      return cleanText;
    }

    const open = formatAnsiOpen(style, this.colorDepth, this.theme.palette, this.attributes);
    const close = formatAnsiClose(style, this.colorDepth, keepBg !== undefined, this.attributes);

    if (!open && !close) {
      return cleanText;
    }

    // After a close, put the row background back (it was part of the open of
    // an earlier span, or the close dropped it).
    // (`restoreBg` false: the span has no background of its own, so the close left the row's.)
    return `${open}${cleanText}${close}${close && keepBg && restoreBg ? keepBg : ""}`;
  }

  /**
   * Formats a StyledSpan.
   */
  formatSpan(span: StyledSpan): string {
    const text = this.formatText(span.text, span.style);
    return this.linked(span, text);
  }

  /** Wraps formatted text in an OSC 8 hyperlink when the span has a safe `link`. */
  private linked(span: StyledSpan, text: string): string {
    if (!this.hyperlinks || !span.link || !text) return text;
    // The URL must not carry control characters that would end the sequence.
    const url = [...span.link]
      .filter((ch) => ch.charCodeAt(0) > 31 && ch.charCodeAt(0) !== 127)
      .join("");
    return `${OSC8_OPEN}${url}${OSC8_ST}${text}${OSC8_OPEN}${OSC8_ST}`;
  }

  /** The escape that sets the background of a token (e.g. "bg"), or "" at color depth 0 or without one. */
  bgOpenFor(token: string): string {
    const style = this.resolveStyle(token);
    if (!style?.bg || this.colorDepth === 0) return "";
    return formatAnsiOpen({ bg: style.bg }, this.colorDepth, this.theme.palette);
  }

  /**
   * One screen row painted edge to edge: the row background is set once, spans
   * restore it after each close, and an erase-to-end-of-line (which takes the
   * active background) fills the rest of the row, so no space padding is sent.
   * A last span with its own background (a panel, the status line) extends that
   * background to the edge. Without a background token (or at color depth 0) the
   * row is formatted as usual.
   */
  formatPaintedLine(line: Line, bgToken = "bg"): string {
    const bgOpen = this.bgOpenFor(bgToken);
    if (!bgOpen) return line.map((span) => this.formatSpan(span)).join("");
    let out = bgOpen;
    let embedded = false;
    for (const span of line) {
      // Unstyled text takes the theme's text color: the terminal's own foreground may not read on this background.
      const ref = span.style ?? "text";
      const own = Boolean(this.resolveStyle(ref)?.bg);
      out += this.linked(span, this.formatText(span.text, ref, bgOpen, own));
      if (span.text.includes("\x1b")) embedded = true;
    }
    const last = line[line.length - 1];
    const lastBg = last?.style ? this.resolveStyle(last.style)?.bg : undefined;
    const tail = lastBg ? formatAnsiOpen({ bg: lastBg }, this.colorDepth, this.theme.palette) : "";
    // A span's own escapes may have reset the background: set it again before the erase.
    if (tail) out += tail;
    else if (embedded) out += bgOpen;
    // Every span closed its own attributes, so the row ends on the row background alone;
    // only text that carried its own escapes needs a full reset (the renderer also resets after a paint).
    return `${out}\x1b[K${embedded ? "\x1b[0m" : ""}`;
  }

  /**
   * Formats an entire Line of StyledSpans into a single rendered string.
   * With `bg` every span is drawn on that background: the background SGR is
   * re-emitted after every span's close (closing with a reset that keeps the
   * background), and the row is padded with background-colored spaces to
   * `fillWidth` columns. At color depth 0 no background is drawn and no
   * padding is added.
   */
  formatLine(line: Line, opts: FormatLineOptions = {}): string {
    const bgStyle = opts.bg ? this.resolveStyle(opts.bg) : null;
    const bgOpen =
      bgStyle?.bg && this.colorDepth > 0
        ? formatAnsiOpen({ bg: bgStyle.bg }, this.colorDepth, this.theme.palette)
        : "";
    if (!bgOpen) {
      return line.map((span) => this.formatSpan(span)).join("");
    }
    let out = bgOpen;
    let width = 0;
    for (const span of line) {
      out += this.linked(span, this.formatText(span.text, span.style, bgOpen));
      width += stringWidth(this.unicode === "ascii" ? toAscii(span.text) : span.text);
    }
    if (opts.fillWidth !== undefined && opts.fillWidth > width) {
      out += " ".repeat(opts.fillWidth - width);
    }
    return `${out}\x1b[0m`;
  }
}
