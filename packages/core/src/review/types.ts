/**
 * Types for multi-model parallel code review.
 * Normative reference: CANONICAL_SPEC §5, ROUTING_AND_BUDGETS §6 (RB-9)
 */

export type ReviewSeverity = "critical" | "warning" | "suggestion" | "nitpick";

export interface RawReviewFinding {
  severity: ReviewSeverity;
  file: string;
  line: number;
  claim: string;
  evidence: string;
}

export interface ReviewFinding extends RawReviewFinding {
  id: string;
  model: string;
  agreeingModels: string[];
  agreed: boolean; // true when 2 or more models reported this finding
  verified: boolean; // true when verified against actual workspace file contents
  verificationNote?: string | undefined;
}

export interface ModelReviewResult {
  model: string;
  findings: RawReviewFinding[];
  summary: string;
  durationMs: number;
  tokens: {
    input: number;
    output: number;
  };
  costUsd?: number | null | undefined;
  error?: string | undefined;
}

export interface MultiModelReviewResult {
  diff: string;
  baseRef: string;
  models: string[];
  results: ModelReviewResult[];
  mergedFindings: ReviewFinding[];
  agreementCount: number; // findings agreed on by 2+ models
  verifiedCount: number;
  estimatedCostUsd: number;
  requiresConfirmation: boolean;
  durationMs: number;
  /** Set when no review could run: "NO_REVIEWER" (no reviewerFn) or "NO_MODELS". */
  error?: "NO_REVIEWER" | "NO_MODELS" | "NEEDS_CONFIRMATION" | undefined;
}

export interface ReviewOptions {
  workspaceRoot: string;
  models?: string[] | undefined;
  baseRef?: string | undefined;
  diff?: string | undefined;
  confirmAboveUsd?: number | undefined;
  verifyFindings?: boolean | undefined;
  reviewerFn?:
    | ((
        model: string,
        diff: string,
        workspaceRoot: string,
        signal?: AbortSignal,
      ) => Promise<ModelReviewResult>)
    | undefined;
  /** The person agreed to the estimated cost of a multi-model review. */
  confirmed?: boolean | undefined;
  signal?: AbortSignal | undefined;
}
