/** Token model shared by the normalizer and the corrector. */

export interface Token {
  /** Text without surrounding punctuation. */
  core: string;
  /** Leading punctuation: `(`, `"`. */
  lead: string;
  /** Trailing punctuation: `.`, `,`, `?`. */
  trail: string;
  /** A rule already produced this token; later passes leave it alone. */
  locked: boolean;
  /** No space before this token. */
  attachLeft?: boolean;
  /** No space after this token. */
  attachRight?: boolean;
}

const LEAD = /^[("'[{`]+/;
const TRAIL = /[.,;:!?)"'\]}`]+$/;

export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const raw of text.split(/\s+/)) {
    if (!raw) continue;
    let core = raw;
    const lead = LEAD.exec(core)?.[0] ?? "";
    core = core.slice(lead.length);
    let trail = TRAIL.exec(core)?.[0] ?? "";
    core = core.slice(0, core.length - trail.length);
    if (core === "") {
      // pure punctuation such as "-" or "..."
      core = trail;
      trail = "";
    }
    out.push({ core, lead, trail, locked: false });
  }
  return out;
}

export function render(tokens: Token[]): string {
  let s = "";
  let prev: Token | undefined;
  for (const t of tokens) {
    const piece = `${t.lead}${t.core}${t.trail}`;
    if (prev) {
      const glue = prev.attachRight || t.attachLeft;
      if (!glue) s += " ";
    }
    s += piece;
    prev = t;
  }
  return s;
}

export function lower(t: Token | undefined): string {
  return t ? t.core.toLowerCase() : "";
}

/** True when the token ends a clause or sentence. */
export function endsClause(t: Token | undefined): boolean {
  return !!t && /[.,;:!?]$/.test(t.trail);
}

const ONES: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};
const TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

export function isNumberWord(w: string): boolean {
  return w in ONES || w in TENS || w === "hundred" || w === "thousand" || w === "million";
}

/**
 * Parses a run of cardinal number words starting at `i` ("forty two", "eight thousand",
 * "one hundred and twenty"). Returns the value and how many tokens it used.
 */
export function parseCardinal(
  tokens: Token[],
  i: number,
): { value: number; len: number } | undefined {
  let total = 0;
  let current = 0;
  let j = i;
  let used = 0;
  let any = false;
  while (j < tokens.length) {
    const t = tokens[j] as Token;
    const w = t.core.toLowerCase();
    if (t.locked) break;
    if (w in ONES) {
      if (any && current % 10 !== 0 && current < 100 && current !== 0) break; // "two three" is not 23
      if (any && current >= 20 && current < 100 && (ONES[w] as number) >= 10) break;
      current += ONES[w] as number;
    } else if (w in TENS) {
      if (current % 100 !== 0 && current !== 0 && current < 100) break;
      current += TENS[w] as number;
    } else if (w === "hundred") {
      if (!any) break;
      current = (current === 0 ? 1 : current) * 100;
    } else if (w === "thousand") {
      if (!any) break;
      total += (current === 0 ? 1 : current) * 1000;
      current = 0;
    } else if (w === "million") {
      if (!any) break;
      total += (current === 0 ? 1 : current) * 1_000_000;
      current = 0;
    } else if (w === "and" && any && j + 1 < tokens.length && isNumberWord(lower(tokens[j + 1]))) {
      // "one hundred and twenty": only inside a hundred or thousand
      if (!(current >= 100 || total > 0)) break;
      j++;
      used++;
      continue;
    } else break;
    any = true;
    j++;
    used++;
    if (endsClause(t)) break;
  }
  if (!any) return undefined;
  return { value: total + current, len: used };
}
