import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import type { Line, StyledSpan } from "../renderer/interface.js";

/**
 * Syntax highlighting for code blocks and diffs (DEC-0113): highlight.js core
 * with a curated language set, registered on first use. hljs scopes map to the
 * semantic `syntax.*` theme tokens. Pure and synchronous; it never throws, and
 * huge blocks and unknown languages fall back to plain text.
 */

type LangFactory = Parameters<typeof hljs.registerLanguage>[1];

/** Canonical language name -> hljs grammar (registered lazily). */
const GRAMMARS: Record<string, LangFactory> = {
  typescript,
  javascript,
  json,
  python,
  go,
  rust,
  java,
  c,
  cpp,
  csharp,
  bash,
  powershell,
  yaml,
  toml: ini,
  markdown,
  diff,
  sql,
  html: xml,
  css,
  dockerfile,
  ruby,
  php,
  kotlin,
  swift,
};

const ALIASES: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  node: "javascript",
  jsonc: "json",
  json5: "json",
  jsonl: "json",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  shellsession: "bash",
  ps1: "powershell",
  pwsh: "powershell",
  ps: "powershell",
  py: "python",
  python3: "python",
  golang: "go",
  rs: "rust",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  h: "c",
  cs: "csharp",
  "c#": "csharp",
  yml: "yaml",
  patch: "diff",
  udiff: "diff",
  htm: "html",
  xml: "html",
  svg: "html",
  vue: "html",
  md: "markdown",
  postgres: "sql",
  postgresql: "sql",
  mysql: "sql",
  sqlite: "sql",
  scss: "css",
  less: "css",
  docker: "dockerfile",
  rb: "ruby",
  kt: "kotlin",
  kts: "kotlin",
  ini: "toml",
};

/** Languages the highlighter understands (for tests and docs). */
export const HIGHLIGHT_LANGUAGES: readonly string[] = Object.keys(GRAMMARS);

/** The canonical language name for a fence label, or undefined when unsupported. */
export function normalizeLanguage(lang: string | undefined): string | undefined {
  const key =
    (lang ?? "")
      .trim()
      .toLowerCase()
      .split(/[\s{,]/)[0] ?? "";
  if (!key) return undefined;
  const name = ALIASES[key] ?? key;
  return name in GRAMMARS ? name : undefined;
}

/** Language for a file name by extension, or undefined. */
export function languageForPath(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const base = path.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  const dot = base.lastIndexOf(".");
  if (dot < 0) return undefined;
  return normalizeLanguage(base.slice(dot + 1));
}

const registered = new Set<string>();

function ensureRegistered(name: string): boolean {
  if (registered.has(name)) return true;
  const factory = GRAMMARS[name];
  if (!factory) return false;
  try {
    hljs.registerLanguage(name, factory);
    registered.add(name);
    return true;
  } catch {
    return false;
  }
}

/** Blocks past these limits are shown as plain text (highlighting is not worth the time). */
export const HIGHLIGHT_MAX_LINES = 2000;
export const HIGHLIGHT_MAX_CHARS = 200_000;

// ---------------------------------------------------------------------------
// hljs scope -> semantic token
// ---------------------------------------------------------------------------

/** The token for one hljs span's class list ("hljs-title function_" -> "syntax.function"). */
function scopeStyle(classes: string[]): string | undefined {
  const names = classes.map((c) => (c.startsWith("hljs-") ? c.slice(5) : c));
  const has = (n: string) => names.includes(n);
  const first = names.find((n) => !n.endsWith("_") && n !== "language") ?? names[0] ?? "";
  if (has("title")) {
    return has("class_") || has("inherited__") ? "syntax.type" : "syntax.function";
  }
  if (has("variable") && has("language_")) return "syntax.keyword";
  if (has("keyword") || has("selector-tag") || has("doctag")) return "syntax.keyword";
  switch (first) {
    case "built_in":
    case "type":
    case "class":
    case "selector-class":
    case "selector-id":
    case "selector-pseudo":
    case "selector-attr":
      return "syntax.type";
    case "string":
    case "regexp":
    case "template-string":
    case "char":
    case "symbol":
    case "template-tag":
      return "syntax.string";
    case "number":
    case "literal":
      return "syntax.number";
    case "comment":
    case "quote":
      return "syntax.comment";
    case "meta":
      return "syntax.keyword";
    case "attr":
    case "attribute":
    case "property":
      return "syntax.function";
    case "name":
    case "tag":
      return "syntax.keyword";
    case "variable":
    case "template-variable":
    case "params":
      return "syntax.variable";
    case "operator":
    case "punctuation":
      return "syntax.punctuation";
    case "section":
      return "md.heading";
    case "bullet":
      return "md.listMarker";
    case "emphasis":
      return "md.italic";
    case "strong":
      return "md.bold";
    case "link":
      return "md.link";
    case "code":
      return "md.code";
    case "addition":
      return "diff.add";
    case "deletion":
      return "diff.del";
    default:
      return undefined;
  }
}

const ENTITY: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
  "&quot;": '"',
  "&#x27;": "'",
  "&#39;": "'",
};
const unescapeHtml = (s: string): string =>
  s.includes("&") ? s.replace(/&(?:lt|gt|amp|quot|#x27|#39);/g, (m) => ENTITY[m] ?? m) : s;

/** Converts hljs HTML output into one Line per source line (styles carry across newlines). */
function htmlToLines(html: string, lang: string): Line[] {
  const lines: Line[] = [[]];
  const stack: (string | undefined)[] = [];
  const current = () => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i]) return stack[i];
    return undefined;
  };
  const push = (text: string) => {
    let style = current();
    // Rust lifetimes ('a) are scoped like symbols but read as types.
    if (style === "syntax.string" && lang === "rust" && /^'[a-z_]\w*$/i.test(text)) {
      style = "syntax.type";
    }
    // PowerShell $true / $false / $null are keywords.
    if (
      style === "syntax.variable" &&
      lang === "powershell" &&
      /^\$(?:true|false|null)$/i.test(text)
    ) {
      style = "syntax.keyword";
    }
    const parts = text.split("\n");
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) lines.push([]);
      const t = (parts[i] ?? "").replace(/\r$/, "");
      if (!t) continue;
      const line = lines[lines.length - 1] as Line;
      const last = line[line.length - 1];
      if (last && last.style === style) last.text += t;
      else line.push(style ? { text: t, style } : { text: t });
    }
  };
  const TAG = /<span class="([^"]*)">|<\/span>/g;
  let at = 0;
  for (let m = TAG.exec(html); m; m = TAG.exec(html)) {
    if (m.index > at) push(unescapeHtml(html.slice(at, m.index)));
    if (m[1] !== undefined) stack.push(scopeStyle(m[1].split(/\s+/).filter(Boolean)));
    else stack.pop();
    at = m.index + m[0].length;
  }
  if (at < html.length) push(unescapeHtml(html.slice(at)));
  return lines;
}

const plainLines = (code: string): Line[] =>
  code.split("\n").map((l) => {
    const t = l.replace(/\r$/, "");
    return t ? [{ text: t }] : [];
  });

const cache = new Map<string, Line[]>();
const CACHE_MAX = 200;

/**
 * Highlights code into one Line per source line, styled with `syntax.*`
 * tokens. An unknown language, a huge block, or any error returns plain lines.
 */
export function highlightCode(code: string, lang: string | undefined): Line[] {
  const name = normalizeLanguage(lang);
  if (!name) return plainLines(code);
  if (code.length > HIGHLIGHT_MAX_CHARS) return plainLines(code);
  let newlines = 0;
  for (let i = code.indexOf("\n"); i !== -1; i = code.indexOf("\n", i + 1)) {
    if (++newlines >= HIGHLIGHT_MAX_LINES) return plainLines(code);
  }
  const key = `${name}\u0000${code}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const lines = highlightUncached(code, name);
  if (lines === undefined) return plainLines(code);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(key, lines);
  return lines;
}

/**
 * One hljs pass for a supported language (size limits already checked).
 * Undefined when the grammar cannot be registered (not cached, as before).
 */
function highlightUncached(code: string, name: string): Line[] | undefined {
  try {
    if (!ensureRegistered(name)) return undefined;
    const html = hljs.highlight(code, { language: name, ignoreIllegals: true }).value;
    const lines = htmlToLines(html, name);
    // hljs never adds or drops lines; if it did, the plain text is the safe answer.
    return lines.length !== code.split("\n").length ? plainLines(code) : lines;
  } catch {
    // Any hljs failure: the plain text is the safe answer.
    return plainLines(code);
  }
}

/**
 * Single diff rows have their own cache, so a big diff neither evicts the
 * code blocks above nor churns through a cache smaller than itself (a 400-row
 * expanded diff re-highlighted every row on every render). Larger than the
 * most rows a diff view highlights; long rows are not kept.
 */
const lineCache = new Map<string, StyledSpan[]>();
const LINE_CACHE_MAX = 1000;
const LINE_CACHE_MAX_CHARS = 2000;

/** Spans of one source line, for callers that re-style them (diff rows). */
export function highlightLine(text: string, lang: string | undefined): StyledSpan[] {
  const name = normalizeLanguage(lang);
  if (!name || text.length > LINE_CACHE_MAX_CHARS || text.includes("\n")) {
    return highlightCode(text, lang)[0] ?? [];
  }
  const key = `${name}\u0000${text}`;
  const hit = lineCache.get(key);
  if (hit) {
    // Least recently used: a hit moves the entry to the back.
    lineCache.delete(key);
    lineCache.set(key, hit);
    return hit;
  }
  const spans = (highlightUncached(text, name) ?? plainLines(text))[0] ?? [];
  if (lineCache.size >= LINE_CACHE_MAX) lineCache.delete(lineCache.keys().next().value as string);
  lineCache.set(key, spans);
  return spans;
}
