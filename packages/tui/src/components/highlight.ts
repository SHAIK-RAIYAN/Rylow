import type { Line } from "../renderer/interface.js";

/**
 * In-house syntax highlighter for fenced code blocks (DEC-0104). It is a small
 * scanner (comments, strings, numbers, keywords, types, calls, punctuation),
 * not a full grammar: good enough to read code in a terminal, with no
 * dependency, and it never throws or loops on odd input.
 */

type Kind =
  | "keyword"
  | "string"
  | "number"
  | "comment"
  | "function"
  | "type"
  | "variable"
  | "punctuation"
  | "plain";

interface Tok {
  text: string;
  kind: Kind;
}

const KIND_STYLE: Record<Exclude<Kind, "plain">, string> = {
  keyword: "syntax.keyword",
  string: "syntax.string",
  number: "syntax.number",
  comment: "syntax.comment",
  function: "syntax.function",
  type: "syntax.type",
  variable: "syntax.variable",
  punctuation: "syntax.punctuation",
};

const words = (s: string): Set<string> => new Set(s.split(/\s+/).filter(Boolean));

interface LangDef {
  keywords: Set<string>;
  types?: Set<string>;
  lineComment?: string[];
  blockComment?: [string, string][];
  strings: string[];
  /** Identifiers starting with an upper-case letter are types. */
  typeCaps?: boolean;
  /** `$name` is a variable. */
  dollarVars?: boolean;
  /** A string followed by ":" is an object key (JSON). */
  keyColon?: boolean;
  /** `@name` is a keyword (CSS at-rules, decorators). */
  atWords?: boolean;
  /** `name:` (not `::`) is a property (CSS). */
  propColon?: boolean;
  /** Match words without regard to case (SQL). */
  caseInsensitive?: boolean;
  /** Verb-Noun identifiers are functions (PowerShell). */
  verbNoun?: boolean;
  /** Triple-quoted strings (Python). */
  triple?: boolean;
  /** A quote that does not close as a char literal starts a lifetime ('a), not a string (Rust). */
  lifetimes?: boolean;
  hexColors?: boolean;
}

const C_LIKE = { lineComment: ["//"], blockComment: [["/*", "*/"]] as [string, string][] };

const TS_KEYWORDS =
  words(`abstract as async await break case catch class const continue debugger declare
default delete do else enum export extends false finally for from function get if implements import in
instanceof interface is keyof let namespace new null of override private protected public readonly return
satisfies set static super switch this throw true try type typeof undefined var void while with yield`);

const LANGS: Record<string, LangDef> = {
  ts: {
    keywords: TS_KEYWORDS,
    types: words(
      "string number boolean any unknown never object symbol bigint void Promise Array Record",
    ),
    ...C_LIKE,
    strings: ["'", '"', "`"],
    typeCaps: true,
    atWords: true,
  },
  js: {
    keywords: TS_KEYWORDS,
    ...C_LIKE,
    strings: ["'", '"', "`"],
    typeCaps: true,
  },
  json: {
    keywords: words("true false null"),
    lineComment: ["//"],
    blockComment: [["/*", "*/"]],
    strings: ['"'],
    keyColon: true,
  },
  bash: {
    keywords:
      words(`if then else elif fi for while until do done case esac in function select time return
exit break continue export local readonly declare unset source alias echo cd set shift trap eval exec`),
    lineComment: ["#"],
    strings: ["'", '"'],
    dollarVars: true,
  },
  powershell: {
    keywords:
      words(`if else elseif switch foreach for while do until break continue return function filter
param begin process end try catch finally throw trap in exit class enum using $true $false $null`),
    lineComment: ["#"],
    blockComment: [["<#", "#>"]],
    strings: ["'", '"'],
    dollarVars: true,
    verbNoun: true,
    caseInsensitive: true,
  },
  python: {
    keywords:
      words(`False None True and as assert async await break class continue def del elif else except
finally for from global if import in is lambda nonlocal not or pass raise return try while with yield self`),
    types: words("int str float bool list dict set tuple bytes object type"),
    lineComment: ["#"],
    strings: ["'", '"'],
    triple: true,
    typeCaps: true,
    atWords: true,
  },
  go: {
    keywords:
      words(`break case chan const continue default defer else fallthrough for func go goto if import
interface map package range return select struct switch type var true false nil iota`),
    types: words(
      "string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 float32 float64 bool byte rune error any",
    ),
    ...C_LIKE,
    strings: ['"', "`", "'"],
  },
  rust: {
    keywords:
      words(`as async await break const continue crate dyn else enum extern false fn for if impl in let
loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while`),
    types: words(
      "i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box",
    ),
    ...C_LIKE,
    strings: ['"', "'"],
    typeCaps: true,
    lifetimes: true,
  },
  java: {
    keywords:
      words(`abstract assert break case catch class const continue default do else enum extends final
finally for goto if implements import instanceof interface native new package private protected public return
static strictfp super switch synchronized this throw throws transient try void volatile while var record true false null`),
    types: words("int long short byte char float double boolean String Object"),
    ...C_LIKE,
    strings: ['"', "'"],
    typeCaps: true,
    atWords: true,
  },
  c: {
    keywords:
      words(`auto break case const continue default do else enum extern for goto if inline register
restrict return sizeof static struct switch typedef union volatile while NULL true false`),
    types: words(
      "int long short char float double void unsigned signed size_t bool uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t",
    ),
    ...C_LIKE,
    strings: ['"', "'"],
    atWords: true,
  },
  cpp: {
    keywords:
      words(`alignas alignof and asm auto break case catch class const constexpr continue decltype default
delete do dynamic_cast else enum explicit export extern false final for friend goto if inline mutable namespace
new noexcept not nullptr operator or override private protected public register reinterpret_cast return sizeof
static static_assert static_cast struct switch template this throw true try typedef typeid typename union using
virtual volatile while`),
    types: words(
      "int long short char float double void unsigned signed bool size_t string vector map auto",
    ),
    ...C_LIKE,
    strings: ['"', "'"],
    typeCaps: false,
  },
  csharp: {
    keywords:
      words(`abstract as async await base break case catch checked class const continue default delegate do
else enum event explicit extern false finally fixed for foreach goto if implicit in interface internal is lock
namespace new null operator out override params private protected public readonly ref return sealed sizeof
stackalloc static struct switch this throw true try typeof unchecked unsafe using var virtual volatile while yield`),
    types: words("int long short byte char float double decimal bool string object void dynamic"),
    ...C_LIKE,
    strings: ['"', "'"],
    typeCaps: true,
  },
  sql: {
    keywords:
      words(`select from where and or not in is null as join inner left right full outer cross on group by
order having limit offset insert into values update set delete create alter drop table index view database
primary key foreign references unique default check constraint distinct union all exists between like case when
then else end asc desc with returning begin commit rollback`),
    types: words(
      "int integer bigint smallint varchar char text boolean bool date timestamp numeric decimal float real json uuid",
    ),
    lineComment: ["--"],
    blockComment: [["/*", "*/"]],
    strings: ["'", '"'],
    caseInsensitive: true,
  },
  css: {
    keywords: words("important inherit initial unset none auto"),
    blockComment: [["/*", "*/"]],
    strings: ["'", '"'],
    atWords: true,
    propColon: true,
    hexColors: true,
  },
  yaml: {
    keywords: words("true false null yes no on off"),
    lineComment: ["#"],
    strings: ["'", '"'],
  },
  toml: {
    keywords: words("true false"),
    lineComment: ["#"],
    strings: ["'", '"'],
  },
};

const ALIASES: Record<string, string> = {
  typescript: "ts",
  tsx: "ts",
  mts: "ts",
  cts: "ts",
  javascript: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  node: "js",
  jsonc: "json",
  json5: "json",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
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
  htm: "html",
  xml: "html",
  svg: "html",
  md: "markdown",
  postgres: "sql",
  mysql: "sql",
  sqlite: "sql",
  scss: "css",
};

/** Languages the highlighter understands (for tests and docs). */
export const HIGHLIGHT_LANGUAGES: readonly string[] = [
  ...Object.keys(LANGS),
  "diff",
  "html",
  "markdown",
];

/** The canonical language name for a fence label, or undefined when unsupported. */
export function normalizeLanguage(lang: string | undefined): string | undefined {
  const key =
    (lang ?? "")
      .trim()
      .toLowerCase()
      .split(/[\s{,]/)[0] ?? "";
  if (!key) return undefined;
  const name = ALIASES[key] ?? key;
  return name in LANGS || name === "diff" || name === "html" || name === "markdown"
    ? name
    : undefined;
}

const NUMBER_RE =
  /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?[a-zA-Z%]*)/;
/** A closed Rust char literal: 'x', '\n', '\u{1F600}', '\x41'. */
const RUST_CHAR_RE = /^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\}|[^xu])|[^\\'\n])'/u;
const IDENT_RE = /^[A-Za-z_$][\w$]*/;
const WORD_RE = /^[A-Za-z_][\w-]*/;
const PUNCT_RE = /^[{}()[\];,.<>=+\-*/%&|^!~?:@#\\]/;

function scanGeneric(code: string, def: LangDef): Tok[] {
  const out: Tok[] = [];
  const push = (text: string, kind: Kind) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind && (kind === "plain" || kind === "punctuation"))
      last.text += text;
    else out.push({ text, kind });
  };
  const kw = def.caseInsensitive
    ? new Set([...def.keywords].map((w) => w.toLowerCase()))
    : def.keywords;
  const types = def.types
    ? def.caseInsensitive
      ? new Set([...def.types].map((w) => w.toLowerCase()))
      : def.types
    : undefined;
  let i = 0;
  const n = code.length;
  while (i < n) {
    const rest = code.slice(i);
    const ch = code.charAt(i);

    if (ch === "\n" || ch === " " || ch === "\t" || ch === "\r") {
      let j = i + 1;
      while (j < n && " \t\r\n".includes(code.charAt(j))) j++;
      push(code.slice(i, j), "plain");
      i = j;
      continue;
    }

    // Comments
    const lc = def.lineComment?.find((c) => rest.startsWith(c));
    if (lc) {
      let j = code.indexOf("\n", i);
      if (j === -1) j = n;
      push(code.slice(i, j), "comment");
      i = j;
      continue;
    }
    const bc = def.blockComment?.find(([open]) => rest.startsWith(open));
    if (bc) {
      const end = code.indexOf(bc[1], i + bc[0].length);
      const j = end === -1 ? n : end + bc[1].length;
      push(code.slice(i, j), "comment");
      i = j;
      continue;
    }

    // Rust: 'a and 'static are lifetimes, 'x' and '\n' are char literals.
    if (def.lifetimes && ch === "'" && !RUST_CHAR_RE.test(rest)) {
      const lt = /^'[A-Za-z_]\w*/.exec(rest);
      push(lt ? lt[0] : ch, lt ? "type" : "punctuation");
      i += lt ? lt[0].length : 1;
      continue;
    }

    // Strings
    if (def.strings.includes(ch)) {
      let j: number;
      if (def.triple && rest.startsWith(ch.repeat(3))) {
        const end = code.indexOf(ch.repeat(3), i + 3);
        j = end === -1 ? n : end + 3;
      } else {
        j = i + 1;
        while (j < n) {
          const c = code.charAt(j);
          if (c === "\\") {
            j += 2;
            continue;
          }
          if (c === ch) {
            j++;
            break;
          }
          // Only template literals and triple quotes span lines.
          if (c === "\n" && ch !== "`") break;
          j++;
        }
        if (j > n) j = n;
      }
      const text = code.slice(i, j);
      let kind: Kind = "string";
      if (def.keyColon) {
        let k = j;
        while (k < n && " \t".includes(code.charAt(k))) k++;
        if (code.charAt(k) === ":") kind = "type";
      }
      push(text, kind);
      i = j;
      continue;
    }

    if (def.hexColors && ch === "#") {
      const m = /^#[0-9a-fA-F]{3,8}\b/.exec(rest);
      if (m) {
        push(m[0], "number");
        i += m[0].length;
        continue;
      }
    }

    // Variables ($name, ${name}, $1)
    if (def.dollarVars && ch === "$") {
      const m = /^\$(?:\{[^}\n]*\}|[A-Za-z_][\w]*|[0-9@#?$!*-])/.exec(rest);
      if (m) {
        // $true / $false / $null are language keywords, not variables.
        push(
          m[0],
          kw.has(def.caseInsensitive ? m[0].toLowerCase() : m[0]) ? "keyword" : "variable",
        );
        i += m[0].length;
        continue;
      }
    }

    if (def.atWords && ch === "@") {
      const m = /^@[A-Za-z_][\w-]*/.exec(rest);
      if (m) {
        push(m[0], "keyword");
        i += m[0].length;
        continue;
      }
    }

    // Numbers (not when glued to an identifier, handled below since idents consume digits)
    if (/\d/.test(ch)) {
      const m = NUMBER_RE.exec(rest);
      if (m) {
        push(m[0], "number");
        i += m[0].length;
        continue;
      }
    }

    // Identifiers and keywords
    const idRe = def.verbNoun || def.propColon ? WORD_RE : IDENT_RE;
    const idm = idRe.exec(rest);
    if (idm) {
      const word = idm[0];
      const probe = def.caseInsensitive ? word.toLowerCase() : word;
      let k = i + word.length;
      while (k < n && (code.charAt(k) === " " || code.charAt(k) === "\t")) k++;
      const next = code.charAt(k);
      let kind: Kind = "plain";
      if (kw.has(probe)) kind = "keyword";
      else if (types?.has(probe)) kind = "type";
      else if (def.propColon && next === ":" && code.charAt(k + 1) !== ":") kind = "type";
      else if (def.verbNoun && /^[A-Za-z]+-[A-Za-z]+$/.test(word)) kind = "function";
      else if (next === "(") kind = "function";
      else if (def.typeCaps && /^[A-Z]/.test(word)) kind = "type";
      push(word, kind);
      i += word.length;
      continue;
    }

    if (PUNCT_RE.test(ch)) {
      push(ch, "punctuation");
      i++;
      continue;
    }

    // Anything else (unicode letters, stray bytes): one character, plain.
    const cp = code.codePointAt(i) ?? 0;
    const len = cp > 0xffff ? 2 : 1;
    push(code.slice(i, i + len), "plain");
    i += len;
  }
  return out;
}

/** Splits tokens on newlines into one Line per source line. */
function toLines(tokens: Tok[]): Line[] {
  const lines: Line[] = [[]];
  for (const tok of tokens) {
    const parts = tok.text.split("\n");
    parts.forEach((part, idx) => {
      if (idx > 0) lines.push([]);
      const text = part.replace(/\r$/, "");
      if (text) {
        const style = tok.kind === "plain" ? undefined : KIND_STYLE[tok.kind];
        (lines[lines.length - 1] as Line).push(style ? { text, style } : { text });
      }
    });
  }
  return lines;
}

function highlightDiff(code: string): Line[] {
  return code.split("\n").map((raw): Line => {
    const text = raw.replace(/\r$/, "");
    if (!text) return [];
    if (text.startsWith("+++") || text.startsWith("---") || text.startsWith("diff ")) {
      return [{ text, style: "syntax.keyword" }];
    }
    if (text.startsWith("@@")) return [{ text, style: "diff.hunk" }];
    if (text.startsWith("+")) return [{ text, style: "diff.add" }];
    if (text.startsWith("-")) return [{ text, style: "diff.del" }];
    return [{ text }];
  });
}

function highlightMarkdown(code: string): Line[] {
  let inFence = false;
  return code.split("\n").map((raw): Line => {
    const text = raw.replace(/\r$/, "");
    if (/^\s*(```|~~~)/.test(text)) {
      inFence = !inFence;
      return [{ text, style: "syntax.punctuation" }];
    }
    if (inFence) return text ? [{ text, style: "syntax.string" }] : [];
    if (/^#{1,6}\s/.test(text)) return [{ text, style: "syntax.keyword" }];
    const bullet = /^(\s*(?:[-*+]|\d+\.)\s)(.*)$/.exec(text);
    if (bullet) {
      return [{ text: bullet[1] ?? "", style: "syntax.punctuation" }, { text: bullet[2] ?? "" }];
    }
    if (/^\s*>/.test(text)) return [{ text, style: "syntax.comment" }];
    return text ? [{ text }] : [];
  });
}

function highlightHtml(code: string): Line[] {
  const out: Tok[] = [];
  let i = 0;
  const n = code.length;
  const push = (text: string, kind: Kind) => {
    if (text) out.push({ text, kind });
  };
  while (i < n) {
    if (code.startsWith("<!--", i)) {
      const end = code.indexOf("-->", i + 4);
      const j = end === -1 ? n : end + 3;
      push(code.slice(i, j), "comment");
      i = j;
    } else if (code.charAt(i) === "<" && /[A-Za-z/!?]/.test(code.charAt(i + 1))) {
      const m = /^<\/?[A-Za-z!?][\w:.-]*/.exec(code.slice(i));
      const tag = m ? m[0] : "<";
      push("<", "punctuation");
      push(tag.slice(1), "keyword");
      i += tag.length;
      // attributes up to ">"
      while (i < n && code.charAt(i) !== ">") {
        const c = code.charAt(i);
        if (c === '"' || c === "'") {
          let j = code.indexOf(c, i + 1);
          j = j === -1 ? n : j + 1;
          push(code.slice(i, j), "string");
          i = j;
        } else if (/\s/.test(c)) {
          let j = i + 1;
          while (j < n && /\s/.test(code.charAt(j))) j++;
          push(code.slice(i, j), "plain");
          i = j;
        } else {
          const am = /^[^\s=>"'/]+/.exec(code.slice(i));
          if (am) {
            push(am[0], "type");
            i += am[0].length;
          } else {
            push(c, "punctuation");
            i++;
          }
        }
      }
      if (i < n) {
        push(">", "punctuation");
        i++;
      }
    } else {
      let j = code.indexOf("<", i + 1);
      if (j === -1) j = n;
      push(code.slice(i, j), "plain");
      i = j;
    }
  }
  return toLines(out);
}

function highlightKeyValue(code: string, def: LangDef, toml: boolean): Line[] {
  return code.split("\n").map((raw): Line => {
    const text = raw.replace(/\r$/, "");
    if (!text.trim()) return [];
    if (toml && /^\s*\[.*\]\s*$/.test(text)) return [{ text, style: "syntax.keyword" }];
    const m = toml
      ? /^(\s*)([A-Za-z0-9_."'-]+)(\s*=\s*)(.*)$/.exec(text)
      : /^(\s*(?:-\s+)?)([A-Za-z0-9_."'/-][^:#]*?)(\s*:)(\s.*|$)/.exec(text);
    if (m) {
      const head: Line = [
        { text: m[1] ?? "" },
        { text: m[2] ?? "", style: "syntax.type" },
        { text: m[3] ?? "", style: "syntax.punctuation" },
      ];
      const valueLines = toLines(scanGeneric(m[4] ?? "", def));
      return [...head, ...(valueLines[0] ?? [])];
    }
    return toLines(scanGeneric(text, def))[0] ?? [];
  });
}

const cache = new Map<string, Line[]>();
const CACHE_MAX = 200;

/**
 * Highlights code into one Line per source line, styled with `syntax.*`
 * tokens. An unknown language returns plain lines.
 */
export function highlightCode(code: string, lang: string | undefined): Line[] {
  const name = normalizeLanguage(lang);
  if (!name) return code.split("\n").map((l) => (l ? [{ text: l.replace(/\r$/, "") }] : []));
  const key = `${name}\u0000${code}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let lines: Line[];
  try {
    if (name === "diff") lines = highlightDiff(code);
    else if (name === "markdown") lines = highlightMarkdown(code);
    else if (name === "html") lines = highlightHtml(code);
    else if (name === "yaml") lines = highlightKeyValue(code, LANGS.yaml as LangDef, false);
    else if (name === "toml") lines = highlightKeyValue(code, LANGS.toml as LangDef, true);
    else lines = toLines(scanGeneric(code, LANGS[name] as LangDef));
  } catch {
    lines = code.split("\n").map((l) => (l ? [{ text: l }] : []));
  }
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(key, lines);
  return lines;
}
