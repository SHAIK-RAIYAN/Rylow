import type { CorrectionRecord, Vocabulary } from "../types.js";
import { isCommonWord } from "./common-words.js";
import { levenshtein } from "./similarity.js";
import { DOT_NAMES, FILE_EXTENSIONS } from "./static-terms.js";
import { endsClause, isNumberWord, lower, parseCardinal, type Token } from "./tokens.js";

type Log = CorrectionRecord[];

function original(tokens: Token[], from: number, to: number): string {
  return tokens
    .slice(from, to)
    .map((t) => `${t.lead}${t.core}${t.trail}`)
    .join(" ");
}

function replace(
  tokens: Token[],
  from: number,
  to: number,
  core: string,
  kind: CorrectionRecord["kind"],
  log: Log,
  extra: Partial<Token> = {},
): void {
  const first = tokens[from] as Token;
  const last = tokens[to - 1] as Token;
  const tok: Token = { core, lead: first.lead, trail: last.trail, locked: true, ...extra };
  log.push({ from: original(tokens, from, to), to: `${tok.lead}${core}${tok.trail}`, kind });
  tokens.splice(from, to - from, tok);
}

/* ------------------------------------------------------------------ casing commands */

const CASE_STYLES: Array<{
  words: string[];
  style: "camel" | "snake" | "pascal" | "kebab" | "constant";
}> = [
  { words: ["screaming", "snake", "case"], style: "constant" },
  { words: ["upper", "snake", "case"], style: "constant" },
  { words: ["constant", "case"], style: "constant" },
  { words: ["camel", "case"], style: "camel" },
  { words: ["snake", "case"], style: "snake" },
  { words: ["pascal", "case"], style: "pascal" },
  { words: ["kebab", "case"], style: "kebab" },
];

const CASE_STOPS = new Set(
  "and then to in with the from for of is on into so but or when that which as at by it its this these those if".split(
    " ",
  ),
);

function applyStyle(words: string[], style: string): string {
  const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
  switch (style) {
    case "camel":
      return words.map((w, i) => (i === 0 ? w : cap(w))).join("");
    case "pascal":
      return words.map(cap).join("");
    case "snake":
      return words.join("_");
    case "kebab":
      return words.join("-");
    default:
      return words.join("_").toUpperCase();
  }
}

function casingCommands(tokens: Token[], log: Log): void {
  for (let i = 0; i < tokens.length; i++) {
    for (const s of CASE_STYLES) {
      const n = s.words.length;
      if (!s.words.every((w, k) => lower(tokens[i + k]) === w) || tokens[i]?.locked) continue;
      if (s.words.slice(0, -1).some((_, k) => tokens[i + k]?.trail)) continue;
      let j = i + n;
      const words: string[] = [];
      let prevEnds = endsClause(tokens[i + n - 1]);
      while (j < tokens.length && words.length < 6 && !prevEnds) {
        const t = tokens[j] as Token;
        const w = t.core.toLowerCase();
        if (CASE_STOPS.has(w) || !/^[a-z0-9]+$/.test(w) || t.locked) break;
        words.push(w);
        prevEnds = endsClause(t);
        j++;
      }
      if (words.length === 0) continue;
      replace(tokens, i, j, applyStyle(words, s.style), "spoken-form", log);
      break;
    }
  }
}

/* ------------------------------------------------------------------ paths and symbols */

type Op = { kind: "slash" | "dot" | "underscore" | "dash" | "at"; len: number; ch: string };

function opAt(tokens: Token[], i: number): Op | undefined {
  const t = tokens[i];
  if (!t || t.locked) return undefined;
  const w = lower(t);
  const nxt = lower(tokens[i + 1]);
  const mid = !t.trail && !t.lead; // middle tokens of a spoken operator carry no punctuation
  if (w === "forward" && nxt === "slash" && mid) return { kind: "slash", len: 2, ch: "/" };
  if (w === "slash") return { kind: "slash", len: 1, ch: "/" };
  if (w === "back" && nxt === "slash" && mid) return { kind: "slash", len: 2, ch: "\\" };
  if (w === "backslash") return { kind: "slash", len: 1, ch: "\\" };
  if (w === "underscore") return { kind: "underscore", len: 1, ch: "_" };
  if (w === "dot") return { kind: "dot", len: 1, ch: "." };
  if (w === "dash" || w === "hyphen") return { kind: "dash", len: 1, ch: "-" };
  if (w === "at" && nxt === "sign" && mid) return { kind: "at", len: 2, ch: "@" };
  return undefined;
}

function isRunWord(t: Token | undefined): boolean {
  return !!t && !t.locked && /^[A-Za-z0-9~$][A-Za-z0-9]*$/.test(t.core) && !t.lead;
}

function termTexts(vocab: Vocabulary): Set<string> {
  const cached = termTextCache.get(vocab);
  if (cached) return cached;
  const s = new Set<string>();
  for (const t of vocab.terms) s.add(t.text.toLowerCase());
  termTextCache.set(vocab, s);
  return s;
}
const termTextCache = new WeakMap<Vocabulary, Set<string>>();

/** Collapses "src slash utils dot ts" into src/utils.ts and validates it against the workspace. */
function pathRuns(tokens: Token[], vocab: Vocabulary, log: Log): void {
  const terms = termTexts(vocab);
  const files = vocab.files;
  const fileLower = new Map(files.map((f) => [f.toLowerCase(), f]));

  let i = 0;
  while (i < tokens.length) {
    const start = i;
    let j = i;
    let s = "";
    let ops = 0;
    let hasSlashOrUnderscore = false;
    let hasExt = false;
    let flag = false;
    let lastWasOp = false;
    let endJ = -1; // last index (exclusive) at which the run was valid
    let endS = "";

    const first = opAt(tokens, j);
    const atSentenceStart = j === 0 || endsClause(tokens[j - 1]);
    if (
      first?.kind === "slash" &&
      first.ch === "/" &&
      atSentenceStart &&
      isRunWord(tokens[j + first.len])
    ) {
      // "slash model" at the start of a sentence: a slash command
      s = "/";
      j += first.len;
      ops++;
      hasSlashOrUnderscore = true;
      lastWasOp = true;
    } else if (first?.kind === "at" && isRunWord(tokens[j + first.len])) {
      s = "@";
      j += first.len;
      lastWasOp = true;
    } else if (
      first?.kind === "dot" &&
      DOT_NAMES.has(lower(tokens[j + 1])) &&
      (j === 0 ||
        !isRunWord(tokens[j - 1]) ||
        endsClause(tokens[j - 1]) ||
        isCommonWord(lower(tokens[j - 1])))
    ) {
      s = ".";
      j += 1;
      ops++;
      lastWasOp = true;
    } else if (
      first?.kind === "dash" &&
      lower(tokens[j + 1]) === "dash" &&
      isRunWord(tokens[j + 2])
    ) {
      s = "--";
      j += 2;
      flag = true;
      ops += 2;
      lastWasOp = true;
    } else if (
      first?.kind === "dash" &&
      tokens[j + 1]?.core.length === 1 &&
      isRunWord(tokens[j + 1]) &&
      /^[a-z]$/i.test(tokens[j + 1]?.core ?? "")
    ) {
      s = "-";
      j += 1;
      ops++;
      lastWasOp = true;
    } else if (!isRunWord(tokens[j])) {
      i++;
      continue;
    }

    for (;;) {
      if (j >= tokens.length) break;
      const t = tokens[j] as Token;
      if (lastWasOp) {
        const op = opAt(tokens, j);
        if (op?.kind === "underscore" && s.endsWith("_")) {
          s += "_";
          j += op.len;
          continue;
        }
        if (!isRunWord(t)) break;
        s += t.core;
        lastWasOp = false;
        j++;
        endJ = j;
        endS = s;
        if (t.trail) break;
        continue;
      }
      if (s === "" || !s) {
        if (!isRunWord(t)) break;
        s += t.core;
        j++;
        endJ = j;
        endS = s;
        if (t.trail) break;
        continue;
      }
      // after a word: expect an operator
      if ((tokens[j - 1] as Token).trail) break;
      const op = opAt(tokens, j);
      if (!op || op.kind === "at") break;
      const after = tokens[j + op.len];
      if (!isRunWord(after) && !(op.kind === "underscore" && lower(after) === "underscore")) break;
      const nextWord = lower(after);
      if (op.kind === "dot") {
        const ext = FILE_EXTENSIONS.has(nextWord);
        const inVocab = terms.has(`${s}.${after?.core ?? ""}`.toLowerCase());
        if (!ext && !inVocab) break;
        // "copy dot env": a leading dot on a dotfile name, not "copy.env"
        if (DOT_NAMES.has(nextWord) && isCommonWord(s) && !inVocab) break;
        if (ext) hasExt = true;
      } else if (op.kind === "dash") {
        const inVocab = terms.has(`${s}-${after?.core ?? ""}`.toLowerCase());
        if (!flag && !hasSlashOrUnderscore && !inVocab) break;
      } else {
        hasSlashOrUnderscore = true;
      }
      s += op.ch;
      ops++;
      j += op.len;
      lastWasOp = true;
    }

    if (
      endJ > start &&
      ops > 0 &&
      endS.length > 0 &&
      (hasSlashOrUnderscore ||
        hasExt ||
        flag ||
        endS.includes(".") ||
        endS.includes("-") ||
        endS.startsWith("@"))
    ) {
      let text = endS;
      let kind: CorrectionRecord["kind"] = "spoken-form";
      // Validate against real files.
      if (/[/\\]|\.[A-Za-z0-9]+$/.test(text) && files.length) {
        const exact = fileLower.get(text.toLowerCase());
        if (exact) {
          if (exact !== text) kind = "path";
          text = exact;
        } else {
          const suffix = files.filter((f) => f.toLowerCase().endsWith(`/${text.toLowerCase()}`));
          if (suffix.length === 1 && suffix[0]) {
            text = suffix[0].slice(suffix[0].length - text.length);
            kind = "path";
          } else if (text.length >= 8) {
            const near = nearestFile(text, files);
            if (near) {
              text = near;
              kind = "path";
            }
          }
        }
      }
      replace(tokens, start, endJ, text, kind, log);
      i = start + 1;
    } else {
      i = start + 1;
    }
  }
}

function nearestFile(text: string, files: string[]): string | undefined {
  const t = text.toLowerCase();
  let best: string | undefined;
  let bestD = 3;
  let ties = 0;
  for (const f of files) {
    if (Math.abs(f.length - t.length) > 2) continue;
    const d = levenshtein(f.toLowerCase(), t, 2);
    if (d < bestD) {
      bestD = d;
      best = f;
      ties = 1;
    } else if (d === bestD && best) ties++;
  }
  return best && ties === 1 && bestD <= 2 ? best : undefined;
}

const SYMBOLS: Array<{ words: string[]; ch: string; left?: boolean; right?: boolean }> = [
  { words: ["open", "parenthesis"], ch: "(", right: true },
  { words: ["open", "paren"], ch: "(", right: true },
  { words: ["left", "paren"], ch: "(", right: true },
  { words: ["close", "parenthesis"], ch: ")", left: true },
  { words: ["close", "paren"], ch: ")", left: true },
  { words: ["right", "paren"], ch: ")", left: true },
  { words: ["open", "bracket"], ch: "[", right: true },
  { words: ["close", "bracket"], ch: "]", left: true },
  { words: ["open", "brace"], ch: "{", right: true },
  { words: ["open", "curly"], ch: "{", right: true },
  { words: ["close", "brace"], ch: "}", left: true },
  { words: ["close", "curly"], ch: "}", left: true },
  { words: ["triple", "equals"], ch: "===" },
  { words: ["double", "equals"], ch: "==" },
  { words: ["not", "equals"], ch: "!=" },
  { words: ["equals", "sign"], ch: "=" },
  { words: ["equal", "sign"], ch: "=" },
  { words: ["fat", "arrow"], ch: "=>" },
  { words: ["double", "ampersand"], ch: "&&" },
  { words: ["double", "pipe"], ch: "||" },
  { words: ["hash", "sign"], ch: "#", right: true },
  { words: ["pound", "sign"], ch: "#", right: true },
  { words: ["dollar", "sign"], ch: "$", right: true },
  { words: ["percent", "sign"], ch: "%", left: true },
  { words: ["plus", "sign"], ch: "+" },
  { words: ["minus", "sign"], ch: "-" },
  { words: ["question", "mark"], ch: "?", left: true },
  { words: ["exclamation", "mark"], ch: "!", left: true },
  { words: ["exclamation", "point"], ch: "!", left: true },
  { words: ["semicolon"], ch: ";", left: true },
  { words: ["colon"], ch: ":", left: true },
  { words: ["ampersand"], ch: "&" },
  { words: ["backtick"], ch: "`" },
  { words: ["tilde"], ch: "~", right: true },
  { words: ["asterisk"], ch: "*" },
];

function symbolWords(tokens: Token[], log: Log): void {
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]?.locked) continue;
    for (const s of SYMBOLS) {
      const n = s.words.length;
      if (!s.words.every((w, k) => lower(tokens[i + k]) === w && !tokens[i + k]?.locked)) continue;
      if (s.words.slice(0, -1).some((_, k) => tokens[i + k]?.trail)) continue;
      if ((s.left && i === 0) || (s.ch === ":" && i === 0)) continue;
      const extra: Partial<Token> = {};
      if (s.left) extra.attachLeft = true;
      if (s.right) extra.attachRight = true;
      // "colon", "semicolon": keep a trailing sentence mark off the symbol itself
      replace(tokens, i, i + n, s.ch, "spoken-form", log, extra);
      break;
    }
  }
}

/* ------------------------------------------------------------------ numbers */

const NUM_PREV = new Set(
  "version port line lines number step python node v top error status code exit http release page issue pull row column index id".split(
    " ",
  ),
);
const NUM_NEXT = new Set(
  "percent milliseconds millisecond seconds second minutes minute hours hour days day ms kilobytes megabytes gigabytes kb mb gb times retries bytes tokens items characters threads workers requests attempts lines columns pixels px".split(
    " ",
  ),
);

function numbers(tokens: Token[], log: Log): void {
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i] as Token;
    if (t.locked || !isNumberWord(lower(t))) {
      i++;
      continue;
    }
    const num = parseCardinal(tokens, i);
    if (!num) {
      i++;
      continue;
    }
    let end = i + num.len;
    let text = String(num.value);
    // "three point eleven (point two)": a version or a decimal
    const parts: number[] = [num.value];
    let k = end;
    while (lower(tokens[k]) === "point" && !tokens[k - 1]?.trail) {
      const nxt = parseCardinal(tokens, k + 1);
      if (!nxt) break;
      parts.push(nxt.value);
      k += 1 + nxt.len;
    }
    const prev = lower(tokens[i - 1]);
    const next =
      lower(tokens[k]) === "per" && lower(tokens[k + 1]) === "cent" ? "percent" : lower(tokens[k]);
    const ctx = NUM_PREV.has(prev) || NUM_NEXT.has(next);
    if (parts.length >= 2 && (ctx || parts.length >= 3)) {
      text = parts.join(".");
      end = k;
    } else if (!ctx) {
      i += num.len;
      continue;
    }
    if (next === "percent" && end === k) {
      const pend = lower(tokens[k]) === "per" ? k + 2 : k + 1;
      replace(tokens, i, pend, `${text}%`, "spoken-form", log);
      i++;
      continue;
    }
    replace(tokens, i, end, text, "spoken-form", log);
    i++;
  }
}

/* ------------------------------------------------------------------ spelled acronyms */

const BUILTIN_ACRONYMS =
  "AI API APIs ID IDs UI UX OS IO CLI SDK URL URI SQL CSS HTML JSON YAML HTTP HTTPS TLS SSL SSH DNS TCP UDP CPU GPU RAM LLM MCP JWT CI CD PR ORM REST RAG TUI GUI IDE NPM".split(
    " ",
  );

function acronymMap(vocab: Vocabulary): Map<string, string> {
  const cached = acronymCache.get(vocab);
  if (cached) return cached;
  const m = new Map<string, string>();
  for (const a of BUILTIN_ACRONYMS) m.set(a.toLowerCase(), a);
  for (const t of vocab.terms) {
    if (
      /^[A-Za-z]{2,6}$/.test(t.text) &&
      t.text.replace(/[^A-Z]/g, "").length >= t.text.length - 1
    ) {
      m.set(t.text.toLowerCase(), t.text);
    }
  }
  acronymCache.set(vocab, m);
  return m;
}
const acronymCache = new WeakMap<Vocabulary, Map<string, string>>();

function acronyms(tokens: Token[], vocab: Vocabulary, log: Log): void {
  const map = acronymMap(vocab);
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i] as Token;
    if (t.locked || !/^[A-Za-z]$/.test(t.core)) {
      i++;
      continue;
    }
    let j = i;
    let letters = "";
    while (j < tokens.length) {
      const u = tokens[j] as Token;
      if (u.locked || !/^[A-Za-z]$/.test(u.core)) break;
      if (j > i && (tokens[j - 1] as Token).trail && !/^\.$/.test((tokens[j - 1] as Token).trail))
        break;
      letters += u.core;
      j++;
      if (u.trail && u.trail !== ".") break;
    }
    // try the longest run first, then shorter prefixes ("a p i key")
    let done = false;
    for (let end = j; end - i >= 2 && !done; end--) {
      const cand = letters.slice(0, end - i).toLowerCase();
      const hit = map.get(cand);
      if (hit) {
        replace(tokens, i, end, hit, "acronym", log, { locked: false });
        done = true;
      }
    }
    i += 1;
  }
}

/* ------------------------------------------------------------------ entry */

/** Spoken-form normalization: casing commands, paths, symbols, numbers, spelled acronyms. */
export function normalizeSpoken(tokens: Token[], vocab: Vocabulary, log: Log): void {
  casingCommands(tokens, log);
  pathRuns(tokens, vocab, log);
  symbolWords(tokens, log);
  numbers(tokens, log);
  acronyms(tokens, vocab, log);
}
