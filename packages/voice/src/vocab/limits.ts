import type { VocabTerm, Vocabulary } from "../types.js";
import { isIdentifierLike } from "./build.js";

/** Rough token count: about 4 characters per token, at least 1. */
export function estimateTokens(s: string): number {
  return Math.max(1, Math.ceil(s.length / 4));
}

function top(vocab: Vocabulary, max: number, accept: (t: VocabTerm) => boolean): VocabTerm[] {
  const out: VocabTerm[] = [];
  for (const t of vocab.terms) {
    if (out.length >= max) break;
    if (accept(t)) out.push(t);
  }
  return out;
}

/** Form an engine that hears words should get: identifiers are sent as spoken words. */
function engineForm(t: VocabTerm): string {
  return isIdentifierLike(t.text) && !/\./.test(t.text) ? t.spoken : t.text;
}

/**
 * Deepgram `keyterm` values: at most 100 terms and 500 tokens in total. No weights exist,
 * so only the top terms go. Terms with `?`, `&`, `#`, commas or spaces-only are skipped
 * because each one becomes its own query parameter.
 */
export function deepgramKeyterms(vocab: Vocabulary, maxTerms = 40, maxTokens = 500): string[] {
  const out: string[] = [];
  let tokens = 0;
  for (const t of top(vocab, Math.min(maxTerms, 100) * 3, () => true)) {
    if (out.length >= Math.min(maxTerms, 100)) break;
    const form = engineForm(t);
    if (/[?&#,]/.test(form)) continue;
    const cost = estimateTokens(form) + 1;
    if (tokens + cost > maxTokens) break;
    tokens += cost;
    out.push(form);
  }
  return out;
}

/** ElevenLabs Scribe keyterms: up to 100, each short. */
export function elevenLabsKeyterms(vocab: Vocabulary, maxTerms = 100): string[] {
  return top(vocab, maxTerms * 2, () => true)
    .map(engineForm)
    .filter((f) => f.length <= 50 && f.split(" ").length <= 5)
    .slice(0, maxTerms);
}

/** Soniox `context.terms`: about 300 terms stays far below the 8,000-token cap. */
export function sonioxContext(vocab: Vocabulary, maxTerms = 300) {
  return {
    general: [
      { key: "domain", value: "Software development" },
      { key: "topic", value: "Dictating instructions to a coding assistant" },
    ],
    terms: top(vocab, maxTerms, () => true).map(engineForm),
  };
}

/**
 * sherpa-onnx hotwords for a BPE transducer: one phrase per line, uppercase words
 * (the model's tokens are uppercase), optional `:score`. About 50 high-confidence terms:
 * more terms raise false positives and beam-search cost.
 */
export function sherpaHotwords(vocab: Vocabulary, maxTerms = 50, score = 2.0): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const t of top(vocab, maxTerms * 3, () => true)) {
    if (lines.length >= maxTerms) break;
    const words = t.spoken
      .replace(/[^a-z0-9 ]/g, " ")
      .trim()
      .toUpperCase();
    if (words.length < 3 || seen.has(words)) continue;
    // Single plain words add noise, not accuracy.
    if (!words.includes(" ") && words.length < 5) continue;
    seen.add(words);
    lines.push(`${words} :${score.toFixed(1)}`);
  }
  return lines;
}

/** A comma list for prompt-conditioned engines (Whisper style), within a token budget. */
export function promptTerms(vocab: Vocabulary, budgetTokens = 100): string {
  const out: string[] = [];
  let tokens = 0;
  for (const t of vocab.terms) {
    const cost = estimateTokens(t.text) + 1;
    if (tokens + cost > budgetTokens) break;
    tokens += cost;
    out.push(t.text);
  }
  return out.join(", ");
}
