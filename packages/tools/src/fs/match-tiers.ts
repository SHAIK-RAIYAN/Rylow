/**
 * Line matching tiers shared by edit_file and apply_patch, loosest last:
 * exact, trailing whitespace ignored, surrounding whitespace ignored, then Unicode
 * punctuation folded (curly quotes, dashes, non-breaking spaces). A caller walks the tiers
 * in order and stops at the first one that finds a match.
 */

const UNICODE_FOLDS: Array<[RegExp, string]> = [
  [/[‘’‚‛′]/g, "'"],
  [/[“”„‟″]/g, '"'],
  [/[‐‑‒–—―−]/g, "-"],
  [/[            　]/g, " "],
  [/…/g, "..."],
];

export function foldUnicode(s: string): string {
  let out = s;
  for (const [re, to] of UNICODE_FOLDS) out = out.replace(re, to);
  return out;
}

export interface MatchTier {
  name: "exact" | "rstrip" | "trim" | "unicode";
  norm: (s: string) => string;
}

export const MATCH_TIERS: readonly MatchTier[] = [
  { name: "exact", norm: (s) => s },
  { name: "rstrip", norm: (s) => s.replace(/[ \t]+$/, "") },
  { name: "trim", norm: (s) => s.trim() },
  { name: "unicode", norm: (s) => foldUnicode(s.trim()) },
];

/** Start indexes where `block` matches `lines` under `norm`. */
export function findLineBlock(
  lines: readonly string[],
  block: readonly string[],
  norm: (s: string) => string,
): number[] {
  if (block.length === 0) return [];
  const target = block.map(norm);
  const found: number[] = [];
  for (let i = 0; i + target.length <= lines.length; i++) {
    let match = true;
    for (let j = 0; j < target.length; j++) {
      if (norm(lines[i + j] ?? "") !== target[j]) {
        match = false;
        break;
      }
    }
    if (match) found.push(i);
  }
  return found;
}

const leadingWs = (s: string): string => /^[ \t]*/.exec(s)?.[0] ?? "";

/**
 * Indentation the file uses minus the indentation the model wrote, taken from the first
 * non-blank line of each. Returns undefined when the two are not prefix-compatible (for
 * example tabs against spaces), in which case the replacement must not be re-indented.
 */
export function indentDelta(
  fileLines: readonly string[],
  modelLines: readonly string[],
): { add: string } | { remove: number } | undefined {
  const f = fileLines.find((l) => l.trim() !== "");
  const m = modelLines.find((l) => l.trim() !== "");
  if (f === undefined || m === undefined) return undefined;
  const fw = leadingWs(f);
  const mw = leadingWs(m);
  if (fw === mw) return undefined;
  if (fw.startsWith(mw)) return { add: fw.slice(mw.length) };
  if (mw.startsWith(fw)) {
    const removed = mw.slice(fw.length);
    // Only strip when the removed part is uniform.
    return /^[ ]+$/.test(removed) || /^\t+$/.test(removed) ? { remove: removed.length } : undefined;
  }
  return undefined;
}

/** Applies an indentDelta to every non-blank line. */
export function reindent(
  lines: readonly string[],
  delta: { add: string } | { remove: number } | undefined,
): string[] {
  if (!delta) return [...lines];
  return lines.map((l) => {
    if (l.trim() === "") return l;
    if ("add" in delta) return delta.add + l;
    const ws = leadingWs(l);
    return ws.length >= delta.remove ? l.slice(delta.remove) : l;
  });
}
