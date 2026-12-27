import * as fs from "node:fs";
import * as path from "node:path";
import { type SubagentResult, subagentResultSchema } from "@rylow/protocol";

export interface EvidenceVerificationResult {
  evidence: string;
  valid: boolean;
  reason?: string | undefined;
}

export interface VerifiedFinding {
  claim: string;
  evidence: string[];
  confidence: "high" | "medium" | "low";
  verified: boolean;
  evidenceDetails: EvidenceVerificationResult[];
}

export interface VerificationReport {
  subagentId: string;
  role: string;
  status: SubagentResult["status"];
  verifiedDone: boolean;
  unverifiedDone: boolean;
  evidenceChecks: {
    total: number;
    valid: number;
    invalid: number;
  };
  findings: VerifiedFinding[];
  advisoryHeader: string;
  summaryFormatted: string;
}

export interface VerificationOptions {
  workspaceRoot: string;
  mainTreeChecksRan?: boolean | undefined;
}

export const UNVERIFIED_ADVISORY_HEADER =
  "⚠️ Subagent output is unverified; verify before relying on it.";

/**
 * Validates and normalizes raw subagent result against Zod contract.
 * Enforces ≤6000 char summary limit and synthesizes fallback if invalid.
 * Normative reference: MULTI_AGENT.md §3.1
 */
export function validateSubagentResult(raw: unknown, defaultId = "agt_unknown"): SubagentResult {
  // If raw is a string, attempt JSON extraction
  let candidate = raw;
  if (typeof raw === "string") {
    try {
      const match = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
      const jsonStr = match?.[1] ? match[1] : raw;
      candidate = JSON.parse(jsonStr);
    } catch {
      // Failed to parse JSON from text
      return {
        id: defaultId,
        role: "subagent",
        status: "partial",
        summary: raw.slice(0, 6000),
        findings: [],
        artifacts: [],
        filesChanged: [],
        checks: [],
        assumptions: [],
        risks: ["Failed to parse structured JSON result from subagent"],
        usage: { inputTokens: 0, outputTokens: 0, costUsd: null, turns: 1 },
        transcript: `sessions/unknown/agents/${defaultId}/events.jsonl`,
      };
    }
  }

  // If candidate has a summary exceeding 6000 chars, truncate before schema parsing
  if (
    typeof candidate === "object" &&
    candidate !== null &&
    typeof (candidate as { summary?: unknown }).summary === "string" &&
    (candidate as { summary: string }).summary.length > 6000
  ) {
    candidate = {
      ...candidate,
      summary: `${(candidate as { summary: string }).summary.slice(0, 5950)}... [summary truncated to 6000 characters]`,
    };
  }

  const parseResult = subagentResultSchema.safeParse(candidate);
  if (parseResult.success) {
    const data = parseResult.data;
    // Enforce summary cap (≤ 6000 chars ≈ ≤ 1500 tokens)
    if (data.summary.length > 6000) {
      data.summary = `${data.summary.slice(0, 5950)}... [summary truncated to 6000 characters]`;
    }
    return data;
  }

  // Schema parsing failed; synthesize partial fallback
  const fallbackSummary =
    typeof (candidate as { summary?: unknown })?.summary === "string"
      ? (candidate as { summary: string }).summary.slice(0, 6000)
      : typeof (candidate as { text?: unknown })?.text === "string"
        ? (candidate as { text: string }).text.slice(0, 6000)
        : "Subagent finished with non-conforming result format";

  return {
    id:
      typeof (candidate as { id?: unknown })?.id === "string"
        ? (candidate as { id: string }).id
        : defaultId,
    role:
      typeof (candidate as { role?: unknown })?.role === "string"
        ? (candidate as { role: string }).role
        : "subagent",
    status: "partial",
    summary: fallbackSummary,
    findings: [],
    artifacts: [],
    filesChanged: [],
    checks: [],
    assumptions: [],
    risks: [
      `Zod contract validation errors: ${parseResult.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(", ")}`,
    ],
    usage: { inputTokens: 0, outputTokens: 0, costUsd: null, turns: 1 },
    transcript: `sessions/unknown/agents/${defaultId}/events.jsonl`,
  };
}

/**
 * Auto-checks existence of path:line evidence in the workspace.
 * Non-existent lines are flagged unverified (MULTI_AGENT.md §10).
 */
export function verifySubagentEvidence(
  findings: SubagentResult["findings"],
  workspaceRoot: string,
): VerifiedFinding[] {
  const verifiedFindings: VerifiedFinding[] = [];

  for (const f of findings) {
    const details: EvidenceVerificationResult[] = [];
    let claimVerified = true;

    for (const ev of f.evidence) {
      // Parse evidence patterns: "path/to/file.ts:42", "path/to/file.ts:10-50", "evt_123", "cmd:abc"
      const lineMatch = ev.match(/^((?:[A-Za-z]:[\\/])?[^:]+):(\d+)(?:-(\d+))?(?::\d+)?$/);

      if (lineMatch?.[1] && lineMatch[2]) {
        const relPath = lineMatch[1];
        const startLine = Number.parseInt(lineMatch[2], 10);
        const endLine = lineMatch[3] ? Number.parseInt(lineMatch[3], 10) : startLine;

        // Path jail check: ensure evidence stays inside workspace root
        const absPath = path.resolve(workspaceRoot, relPath);
        const relToRoot = path.relative(path.resolve(workspaceRoot), absPath);
        if (relToRoot.startsWith("..") || path.isAbsolute(relToRoot)) {
          details.push({
            evidence: ev,
            valid: false,
            reason: "Path jail violation: evidence path points outside workspace root",
          });
          claimVerified = false;
          continue;
        }

        if (!fs.existsSync(absPath)) {
          details.push({
            evidence: ev,
            valid: false,
            reason: `File '${relPath}' does not exist in workspace`,
          });
          claimVerified = false;
          continue;
        }

        try {
          const content = fs.readFileSync(absPath, "utf-8");
          const totalLines = content.split(/\r?\n/).length;

          if (startLine < 1 || startLine > totalLines || endLine > totalLines) {
            details.push({
              evidence: ev,
              valid: false,
              reason: `Line reference ${startLine}${lineMatch[3] ? `-${endLine}` : ""} is out of range (file has ${totalLines} lines)`,
            });
            claimVerified = false;
          } else {
            details.push({
              evidence: ev,
              valid: true,
            });
          }
        } catch (err: unknown) {
          details.push({
            evidence: ev,
            valid: false,
            reason: `Could not read file: ${err instanceof Error ? err.message : String(err)}`,
          });
          claimVerified = false;
        }
      } else if (ev.startsWith("evt_") || ev.startsWith("cmd:") || ev.startsWith("task_")) {
        // Event or task identifier evidence
        details.push({
          evidence: ev,
          valid: true,
        });
      } else {
        // Unknown or unstructured evidence format
        details.push({
          evidence: ev,
          valid: false,
          reason: "Unrecognized evidence format; expected 'path:line' or 'evt_*'",
        });
        claimVerified = false;
      }
    }

    verifiedFindings.push({
      claim: f.claim,
      evidence: f.evidence,
      confidence: f.confidence,
      verified: claimVerified && details.length > 0,
      evidenceDetails: details,
    });
  }

  return verifiedFindings;
}

/**
 * Main-agent verification hook for subagent results.
 * Guarantees `unverified-done = 0` by ensuring 'completed'/'done' claims are
 * strictly verified against evidence and main-tree checks before acceptance.
 * Normative reference: MULTI_AGENT §10, BENCHMARKS §6.1
 */
export function verifySubagentResult(
  result: SubagentResult,
  options: VerificationOptions,
): VerificationReport {
  const verifiedFindings = verifySubagentEvidence(result.findings, options.workspaceRoot);

  const totalChecks = verifiedFindings.reduce((acc, f) => acc + f.evidenceDetails.length, 0);
  const validChecks = verifiedFindings.reduce(
    (acc, f) => acc + f.evidenceDetails.filter((d) => d.valid).length,
    0,
  );
  const invalidChecks = totalChecks - validChecks;

  // Verification criteria:
  // 1. All cited line evidence must exist and be valid.
  // 2. If the subagent modified files (filesChanged > 0), verification in the main tree
  //    requires mainTreeChecksRan === true (checks re-run in main tree after merge).
  // 3. Worktree passes are not accepted as final evidence (MULTI_AGENT §10).
  const hasInvalidEvidence = invalidChecks > 0;
  const requiresMainChecks = result.filesChanged.length > 0;
  const mainChecksPassed = options.mainTreeChecksRan === true;

  const isCompleted = result.status === "completed";
  const verifiedDone =
    isCompleted && !hasInvalidEvidence && (!requiresMainChecks || mainChecksPassed);

  // unverifiedDone is true if the subagent claims completed/done but has not been verified
  const unverifiedDone = isCompleted && !verifiedDone;

  const summaryFormatted = [
    UNVERIFIED_ADVISORY_HEADER,
    "",
    `Subagent [${result.role} (${result.id})]: status=${result.status}, verifiedDone=${verifiedDone}`,
    `Summary: ${result.summary}`,
    "",
    `Evidence verification: ${validChecks}/${totalChecks} valid.`,
    ...verifiedFindings.map((f) => {
      const statusIcon = f.verified ? "✓" : "✗";
      return `  [${statusIcon}] (${f.confidence}) ${f.claim}`;
    }),
  ].join("\n");

  return {
    subagentId: result.id,
    role: result.role,
    status: result.status,
    verifiedDone,
    unverifiedDone,
    evidenceChecks: {
      total: totalChecks,
      valid: validChecks,
      invalid: invalidChecks,
    },
    findings: verifiedFindings,
    advisoryHeader: UNVERIFIED_ADVISORY_HEADER,
    summaryFormatted,
  };
}
