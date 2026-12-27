import type { CorrectionRecord, VocabTerm, Vocabulary } from "../types.js";
import { isIdentifierLike, splitIdentifier } from "./build.js";
import { isCommonWord } from "./common-words.js";
import { doubleMetaphone } from "./metaphone.js";
import { normalizeSpoken } from "./normalize.js";
import { editSimilarity, jaroWinkler } from "./similarity.js";
import { lower, render, type Token, tokenize } from "./tokens.js";

export interface PostCorrectOptions {
  /** Remove "um", "uh" and similar. Default true (use on finals). */
  fillers?: boolean;
  /** Run the spoken-form normalizer (paths, symbols, numbers, casing commands). Default true. */
  spoken?: boolean;
  /** Run vocabulary term matching. Default true. */
  terms?: boolean;
}

export interface PostCorrectResult {
  /** The corrected text. */
  text: string;
  /** The input, unchanged, so a correction can be reverted. */
  raw: string;
  corrections: CorrectionRecord[];
}

const FILLERS = new Set(["um", "umm", "uh", "uhh", "uhm", "er", "erm", "hmm", "hm", "mhm", "mm"]);

/** Cues that make an ordinary-word window plausibly an identifier. */
const CUE_BEFORE = new Set(
  "rename renamed replace swap call calls calling function method class hook variable named called import export field property constant interface component symbol param parameter argument".split(
    " ",
  ),
);
const CUE_AFTER = new Set(
  "function method class hook variable component type interface constant field property call calls handler helper".split(
    " ",
  ),
);
/** A fuzzy window never starts or ends with one of these: the shorter window covers it. */
const FUNCTION_WORDS = new Set(
  "to a an the and or of in on at for with is it as by from that this".split(" "),
);
const TRUSTED = new Set(["custom", "model", "project", "dependency"]);

function removeFillers(tokens: Token[], log: CorrectionRecord[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] as Token;
    if (FILLERS.has(t.core.toLowerCase()) && !t.lead) {
      log.push({ from: `${t.core}${t.trail}`, to: "", kind: "filler" });
      const prev = out.at(-1);
      // keep a sentence end the filler carried
      if (/[.!?]/.test(t.trail) && prev && !/[.!?]/.test(prev.trail))
        prev.trail = t.trail.slice(-1);
      continue;
    }
    out.push(t);
  }
  return out;
}

interface Form {
  term: VocabTerm;
  compact: string;
  words: number;
  keys: [string, string];
  alias: boolean;
}

interface Index {
  exact: Map<string, Form[]>;
  buckets: Map<string, Form[]>;
  maxWords: number;
  /** All forms, for the cue check */
  count: number;
}

const indexCache = new WeakMap<Vocabulary, Index>();

function compactOf(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function buildIndex(vocab: Vocabulary): Index {
  const cached = indexCache.get(vocab);
  if (cached) return cached;
  const exact = new Map<string, Form[]>();
  const buckets = new Map<string, Form[]>();
  let maxWords = 1;
  let count = 0;
  const add = (term: VocabTerm, spokenForm: string, alias: boolean) => {
    const compact = compactOf(spokenForm);
    if (compact.length < 3) return;
    const words = Math.max(1, spokenForm.trim().split(/\s+/).length);
    const keys = doubleMetaphone(compact);
    const form: Form = { term, compact, words, keys, alias };
    count++;
    maxWords = Math.max(maxWords, words);
    const list = exact.get(compact);
    if (list) list.push(form);
    else exact.set(compact, [form]);
    for (const c of new Set([keys[0].charAt(0), keys[1].charAt(0), compact.charAt(0)])) {
      if (!c) continue;
      const b = buckets.get(c);
      if (b) b.push(form);
      else buckets.set(c, [form]);
    }
  };
  for (const t of vocab.terms) {
    add(t, t.spoken, false);
    add(t, t.text, false);
    for (const a of t.aliases ?? []) add(t, a, true);
  }
  const idx: Index = { exact, buckets, maxWords: Math.min(maxWords, 6), count };
  indexCache.set(vocab, idx);
  return idx;
}

function isAmbiguous(term: VocabTerm): boolean {
  return (
    term.source !== "custom" &&
    splitIdentifier(term.text).length === 1 &&
    !isIdentifierLike(term.text) &&
    isCommonWord(term.text)
  );
}

function needsCue(term: VocabTerm, words: string[]): boolean {
  return (
    !TRUSTED.has(term.source) &&
    !(term.source === "static" && /^[A-Z]/.test(term.text)) && // brands: TypeScript, GitHub
    isIdentifierLike(term.text) &&
    words.every((w) => isCommonWord(w))
  );
}

function hasCue(tokens: Token[], i: number, n: number): boolean {
  for (let k = Math.max(0, i - 6); k < i; k++) if (CUE_BEFORE.has(lower(tokens[k]))) return true;
  for (let k = i + n; k < Math.min(tokens.length, i + n + 2); k++)
    if (CUE_AFTER.has(lower(tokens[k]))) return true;
  return false;
}

function score(a: string, ak: [string, string], f: Form): number {
  const jw = jaroWinkler(a, f.compact);
  const letters = editSimilarity(a, f.compact);
  const keySim = Math.max(
    editSimilarity(ak[0], f.keys[0]),
    editSimilarity(ak[0], f.keys[1]),
    editSimilarity(ak[1], f.keys[0]),
    editSimilarity(ak[1], f.keys[1]),
  );
  return 0.4 * jw + 0.3 * letters + 0.3 * keySim;
}

function threshold(f: Form): number {
  return f.compact.length >= 5 ? 0.88 : 0.95;
}

function matchTerms(tokens: Token[], vocab: Vocabulary, log: CorrectionRecord[]): void {
  const idx = buildIndex(vocab);
  if (idx.count === 0) return;
  let i = 0;
  while (i < tokens.length) {
    const first = tokens[i] as Token;
    if (first.locked) {
      i++;
      continue;
    }
    let matched = false;
    const maxN = Math.min(idx.maxWords + 1, tokens.length - i, 6);
    for (let n = maxN; n >= 1 && !matched; n--) {
      const win = tokens.slice(i, i + n);
      if (win.some((t) => t.locked)) continue;
      if (win.slice(0, -1).some((t) => t.trail) || win.slice(1).some((t) => t.lead)) continue;
      // A token that is itself an identifier counts as the words it is made of.
      const wordsList = win.flatMap((t) => splitIdentifier(t.core));
      const compact = compactOf(win.map((t) => t.core).join(""));
      if (compact.length < 3 || wordsList.length === 0) continue;
      const original = win.map((t) => t.core).join(" ");

      let chosen: Form | undefined;

      // 1. exact compact match (spoken form, written form or alias)
      const ex = idx.exact.get(compact);
      if (ex) {
        const ranked = [...ex].sort((a, b) => b.term.weight - a.term.weight);
        for (const f of ranked) {
          if (!f.alias && isAmbiguous(f.term)) continue;
          if (needsCue(f.term, wordsList) && !hasCue(tokens, i, n)) continue;
          chosen = f;
          break;
        }
        if (!chosen && ranked.every((f) => f.term.text === original)) {
          // already written as the term; lock it so shorter windows leave it alone
          matched = true;
          win.forEach((t) => {
            t.locked = true;
          });
          i += n;
          break;
        }
      }

      // 2. fuzzy (phonetic + Jaro-Winkler + edit distance)
      const edgeFunction =
        n > 1 && (FUNCTION_WORDS.has(lower(win[0])) || FUNCTION_WORDS.has(lower(win[n - 1])));
      if (!chosen && compact.length >= 4 && !edgeFunction) {
        const allCommon = wordsList.every((w) => isCommonWord(w));
        if (!allCommon) {
          const keys = doubleMetaphone(compact);
          const seen = new Set<Form>();
          let best: { f: Form; s: number } | undefined;
          for (const c of new Set([keys[0].charAt(0), keys[1].charAt(0), compact.charAt(0)])) {
            for (const f of idx.buckets.get(c) ?? []) {
              if (seen.has(f)) continue;
              seen.add(f);
              const ratio =
                Math.min(compact.length, f.compact.length) /
                Math.max(compact.length, f.compact.length);
              if (ratio < 0.7) continue;
              if (Math.abs(f.words - wordsList.length) > 2) continue;
              if (!f.alias && isAmbiguous(f.term)) continue;
              const s = score(compact, keys, f);
              if (s < threshold(f)) continue;
              if (needsCue(f.term, wordsList) && !hasCue(tokens, i, n)) continue;
              if (!best || s > best.s || (s === best.s && f.term.weight > best.f.term.weight)) {
                best = { f, s };
              }
            }
          }
          if (best) chosen = best.f;
        }
      }

      if (!chosen) continue;
      const text = chosen.term.text;
      if (win.length === 1 && first.core === text) {
        first.locked = true;
        matched = true;
        i += 1;
        break;
      }
      const last = win[win.length - 1] as Token;
      const kind: CorrectionRecord["kind"] =
        compact === compactOf(text) &&
        compactOf(original) === compactOf(text) &&
        original.replace(/\s+/g, "").toLowerCase() === text.toLowerCase()
          ? "casing"
          : "term";
      log.push({
        from: `${first.lead}${original}${last.trail}`,
        to: `${first.lead}${text}${last.trail}`,
        kind,
      });
      tokens.splice(i, n, { core: text, lead: first.lead, trail: last.trail, locked: true });
      matched = true;
      i += 1;
    }
    if (!matched) i++;
  }
}

/** Uppercases the first letter after a sentence end when the engine lowercased it. */
function tidy(text: string): string {
  return text.replace(/\s{2,}/g, " ").trim();
}

/**
 * Engine-independent post-correction. Order: filler removal, spoken-form
 * normalization (casing commands, paths validated against real files, symbols, numbers,
 * spelled acronyms), then vocabulary matching on 1 to 6 word windows. The raw text is
 * returned unchanged so a correction can be reverted.
 */
export function postCorrect(
  raw: string,
  vocab: Vocabulary,
  opts: PostCorrectOptions = {},
): PostCorrectResult {
  const corrections: CorrectionRecord[] = [];
  let tokens = tokenize(raw);
  if (opts.fillers !== false) tokens = removeFillers(tokens, corrections);
  if (opts.spoken !== false) normalizeSpoken(tokens, vocab, corrections);
  if (opts.terms !== false) matchTerms(tokens, vocab, corrections);
  const text = tidy(render(tokens));
  return { text, raw, corrections };
}
