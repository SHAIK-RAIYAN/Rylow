import type { RawReviewFinding, ReviewFinding, ReviewSeverity } from "./types.js";

const SEVERITY_RANK: Record<ReviewSeverity, number> = {
  critical: 4,
  warning: 3,
  suggestion: 2,
  nitpick: 1,
};

const STOP_WORDS = new Set([
  "the",
  "a",
  "an",
  "is",
  "it",
  "in",
  "of",
  "to",
  "and",
  "or",
  "for",
  "on",
  "with",
  "as",
  "by",
  "at",
  "from",
  "this",
  "that",
  "be",
  "not",
  "should",
  "could",
  "would",
  "may",
  "might",
]);

/**
 * Normalizes a file path to forward slashes, lowercase.
 */
export function normalizeReviewPath(filePath: string): string {
  return filePath.trim().replace(/\\/g, "/").toLowerCase();
}

/**
 * Extracts normalized word tokens from a string, filtering out punctuation and stop words.
 */
export function tokenizeText(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9_$]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
  return new Set(words);
}

/**
 * Computes Jaccard similarity between two token sets.
 */
export function computeJaccardSimilarity(setA: Set<string>, setB: Set<string>): number {
  if (setA.size === 0 && setB.size === 0) return 1.0;
  if (setA.size === 0 || setB.size === 0) return 0.0;

  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) {
      intersection++;
    }
  }

  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0.0;
}

/**
 * Determines whether two review findings describe the same issue:
 * 1. Same normalized file path
 * 2. Lines within ±3 lines
 * 3. Either exact same line, or claim similarity >= 0.25, or code tokens overlap
 */
export function areFindingsSimilar(
  a: RawReviewFinding,
  b: RawReviewFinding,
  lineThreshold = 3,
  similarityThreshold = 0.25,
): boolean {
  if (normalizeReviewPath(a.file) !== normalizeReviewPath(b.file)) {
    return false;
  }

  const lineDiff = Math.abs(a.line - b.line);
  if (lineDiff > lineThreshold) {
    return false;
  }

  // Exact same line with same or compatible severity is considered a match
  if (lineDiff === 0) {
    return true;
  }

  const tokensA = tokenizeText(`${a.claim} ${a.evidence}`);
  const tokensB = tokenizeText(`${b.claim} ${b.evidence}`);

  const sim = computeJaccardSimilarity(tokensA, tokensB);
  if (sim >= similarityThreshold) {
    return true;
  }

  // Also check if one claim contains the core essence or major keywords of the other
  const claimA = a.claim.toLowerCase();
  const claimB = b.claim.toLowerCase();
  if (claimA.includes(claimB) || claimB.includes(claimA)) {
    return true;
  }

  return false;
}

interface FindingItem {
  model: string;
  finding: RawReviewFinding;
}

/**
 * Deduplicates and merges findings across multiple models.
 * Findings within line ±3 in the same file with similar claims are merged.
 * Marks findings that 2 or more models agree on (agreed: true).
 */
export function dedupeAndMergeFindings(
  findingsByModel: Array<{ model: string; findings: RawReviewFinding[] }>,
): ReviewFinding[] {
  const allItems: FindingItem[] = [];
  for (const entry of findingsByModel) {
    for (const f of entry.findings) {
      allItems.push({ model: entry.model, finding: f });
    }
  }

  if (allItems.length === 0) {
    return [];
  }

  // Group into equivalence clusters using connected components
  const visited = new Set<number>();
  const clusters: FindingItem[][] = [];

  for (let i = 0; i < allItems.length; i++) {
    if (visited.has(i)) continue;
    const itemA = allItems[i];
    if (!itemA) continue;

    visited.add(i);
    const cluster: FindingItem[] = [itemA];

    for (let j = i + 1; j < allItems.length; j++) {
      if (visited.has(j)) continue;
      const itemB = allItems[j];
      if (!itemB) continue;

      // Check if itemB matches any item in current cluster
      const matchesCluster = cluster.some((c) => areFindingsSimilar(c.finding, itemB.finding));
      if (matchesCluster) {
        visited.add(j);
        cluster.push(itemB);
      }
    }

    clusters.push(cluster);
  }

  // Merge each cluster into a single ReviewFinding
  let idCounter = 1;
  const merged: ReviewFinding[] = [];

  for (const cluster of clusters) {
    const primaryItem = cluster[0];
    if (!primaryItem) continue;

    const agreeingModels = Array.from(new Set(cluster.map((c) => c.model)));

    // Choose the highest severity in the cluster
    let highestSeverity: ReviewSeverity = primaryItem.finding.severity;
    let highestRank = SEVERITY_RANK[highestSeverity];
    let bestClaim = primaryItem.finding.claim;
    let bestEvidence = primaryItem.finding.evidence;
    let representativeLine = primaryItem.finding.line;

    for (const item of cluster) {
      const rank = SEVERITY_RANK[item.finding.severity];
      if (rank > highestRank) {
        highestRank = rank;
        highestSeverity = item.finding.severity;
        bestClaim = item.finding.claim;
        bestEvidence = item.finding.evidence;
        representativeLine = item.finding.line;
      } else if (rank === highestRank && item.finding.claim.length > bestClaim.length) {
        bestClaim = item.finding.claim;
        bestEvidence = item.finding.evidence;
      }
    }

    merged.push({
      id: `rev_finding_${idCounter++}`,
      severity: highestSeverity,
      file: primaryItem.finding.file,
      line: representativeLine,
      claim: bestClaim,
      evidence: bestEvidence,
      model: primaryItem.model,
      agreeingModels,
      agreed: agreeingModels.length >= 2,
      verified: false,
    });
  }

  // Sort by severity descending, then file ascending, line ascending
  merged.sort((a, b) => {
    const rankDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (rankDiff !== 0) return rankDiff;
    const fileComp = a.file.localeCompare(b.file);
    if (fileComp !== 0) return fileComp;
    return a.line - b.line;
  });

  return merged;
}
