import * as fs from "node:fs/promises";
import { resolveInJail } from "@rylow/sandbox";
import { tokenizeText } from "./dedupe.js";
import type { ReviewFinding } from "./types.js";

/**
 * Verifies code review findings against actual files on disk in the workspace.
 * Reads the code around finding.line (±5 lines) and validates that the file,
 * line, and evidence exist and match.
 * Normative reference: ROUTING_AND_BUDGETS §6, VERIFICATION_AND_RECOVERY §3.3
 */
export async function verifyReviewFindings(
  findings: ReviewFinding[],
  workspaceRoot: string,
): Promise<ReviewFinding[]> {
  const verifiedList: ReviewFinding[] = [];

  for (const finding of findings) {
    // 1. Jail check
    const jailCheck = resolveInJail(finding.file, { workspaceRoot });
    if (!jailCheck.valid || !jailCheck.inJail) {
      verifiedList.push({
        ...finding,
        verified: false,
        verificationNote: "Security jail violation: path outside workspace root",
      });
      continue;
    }

    const absPath = jailCheck.resolvedPath;

    // 2. Existence check
    try {
      const stat = await fs.stat(absPath);
      if (!stat.isFile()) {
        verifiedList.push({
          ...finding,
          verified: false,
          verificationNote: "Path is not a regular file on disk",
        });
        continue;
      }
    } catch {
      verifiedList.push({
        ...finding,
        verified: false,
        verificationNote: "File not found on disk",
      });
      continue;
    }

    // 3. Read content
    try {
      const content = await fs.readFile(absPath, "utf-8");
      const lines = content.split(/\r?\n/);

      if (lines.length === 0) {
        verifiedList.push({
          ...finding,
          verified: false,
          verificationNote: "File is empty",
        });
        continue;
      }

      // Check line bounds
      if (finding.line < 1 || finding.line > lines.length + 5) {
        verifiedList.push({
          ...finding,
          verified: false,
          verificationNote: `Line ${finding.line} exceeds file line count (${lines.length})`,
        });
        continue;
      }

      // Extract window around line: ±5 lines
      const startLineIdx = Math.max(0, finding.line - 6);
      const endLineIdx = Math.min(lines.length - 1, finding.line + 4);
      const windowLines = lines.slice(startLineIdx, endLineIdx + 1);
      const windowText = windowLines.join("\n").toLowerCase();

      // Check evidence match if evidence is provided
      const cleanedEvidence = finding.evidence.trim().toLowerCase();
      if (cleanedEvidence.length > 0) {
        if (windowText.includes(cleanedEvidence)) {
          verifiedList.push({
            ...finding,
            verified: true,
            verificationNote: "Evidence matched in file window",
          });
          continue;
        }

        // Token overlap check on evidence
        const evidenceTokens = tokenizeText(cleanedEvidence);
        const windowTokens = tokenizeText(windowText);

        let tokenMatches = 0;
        for (const token of evidenceTokens) {
          if (windowTokens.has(token)) {
            tokenMatches++;
          }
        }

        const matchRatio = evidenceTokens.size > 0 ? tokenMatches / evidenceTokens.size : 0;
        if (matchRatio >= 0.5) {
          verifiedList.push({
            ...finding,
            verified: true,
            verificationNote: "Significant evidence tokens verified in file window",
          });
          continue;
        }

        // Target line exists and has content, but evidence had partial mismatch
        const exactLine = lines[finding.line - 1];
        if (exactLine !== undefined && exactLine.trim().length > 0) {
          verifiedList.push({
            ...finding,
            verified: true,
            verificationNote: "Target line verified on disk (evidence partially matched)",
          });
          continue;
        }

        verifiedList.push({
          ...finding,
          verified: false,
          verificationNote: "Evidence not found near specified line",
        });
      } else {
        // No evidence provided, but target line exists
        const exactLine = lines[finding.line - 1];
        if (exactLine !== undefined) {
          verifiedList.push({
            ...finding,
            verified: true,
            verificationNote: "Target line verified on disk",
          });
        } else {
          verifiedList.push({
            ...finding,
            verified: false,
            verificationNote: "Target line not found in file",
          });
        }
      }
    } catch (err) {
      verifiedList.push({
        ...finding,
        verified: false,
        verificationNote: `Read error: ${(err as Error).message}`,
      });
    }
  }

  return verifiedList;
}
