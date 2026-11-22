import type { MultiModelReviewResult } from "./types.js";

/**
 * Formats a MultiModelReviewResult into clear Markdown / terminal-friendly text.
 */
export function formatReviewReport(result: MultiModelReviewResult): string {
  const lines: string[] = [];

  lines.push(`### Parallel Code Review (${result.models.join(", ")})`);
  lines.push("");
  lines.push(`- **Base Ref:** \`${result.baseRef}\``);
  lines.push(`- **Reviewers:** ${result.models.join(", ")}`);
  lines.push(
    `- **Findings:** ${result.mergedFindings.length} (${result.agreementCount} agreed by multiple models, ${result.verifiedCount} verified)`,
  );
  lines.push(
    `- **Execution Time:** ${result.durationMs}ms | **Estimated Cost:** $${result.estimatedCostUsd.toFixed(4)}${
      result.requiresConfirmation ? " ⚠ (Exceeds confirmation threshold)" : ""
    }`,
  );
  lines.push("");

  if (result.mergedFindings.length === 0) {
    lines.push("✓ No issues, bugs, or security vulnerabilities detected in this diff.");
    return lines.join("\n");
  }

  lines.push("---");
  lines.push("");

  for (const finding of result.mergedFindings) {
    const sevBadge = finding.severity.toUpperCase();
    const verBadge = finding.verified
      ? "✓ VERIFIED"
      : `⚠ UNVERIFIED (${finding.verificationNote ?? "not verified"})`;

    lines.push(`#### [${sevBadge}] ${finding.file}:${finding.line}`);
    lines.push(`- **Verification:** ${verBadge}`);

    if (finding.agreed) {
      lines.push(`- **Consensus:** 🤝 AGREED by ${finding.agreeingModels.join(", ")}`);
    } else {
      lines.push(`- **Reviewer:** ${finding.model}`);
    }

    lines.push(`- **Issue:** ${finding.claim}`);
    if (finding.evidence) {
      lines.push(`- **Evidence:** \`${finding.evidence}\``);
    }
    lines.push("");
  }

  // Summary breakdown
  const counts = { critical: 0, warning: 0, suggestion: 0, nitpick: 0 };
  for (const f of result.mergedFindings) {
    counts[f.severity]++;
  }

  lines.push("---");
  lines.push(
    `**Summary:** ${counts.critical} critical · ${counts.warning} warning · ${counts.suggestion} suggestion · ${counts.nitpick} nitpick`,
  );

  return lines.join("\n");
}
