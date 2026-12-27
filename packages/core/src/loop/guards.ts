/**
 * Canonical JSON serialization (sorted keys) for deterministic repetition detection.
 */
function canonicalJson(obj: unknown): string {
  if (obj === null || typeof obj !== "object") {
    return JSON.stringify(obj);
  }
  if (Array.isArray(obj)) {
    return `[${obj.map(canonicalJson).join(",")}]`;
  }
  const keys = Object.keys(obj as Record<string, unknown>).sort();
  const entries = keys.map(
    (k) => `${JSON.stringify(k)}:${canonicalJson((obj as Record<string, unknown>)[k])}`,
  );
  return `{${entries.join(",")}}`;
}

const EXEMPT_TOOLS = new Set(["process_wait", "process_status"]);

/** Successful, non-repeating calls after which an earlier warning is forgotten. */
const CALM_CALLS_TO_FORGIVE = 8;

/** What to tell the model to try instead, per kind of loop. */
export function loopSuggestion(reason: string | undefined): string {
  switch (reason) {
    case "consecutive_failures":
      return "read the last error and change the approach, or ask the user";
    case "repeating_cycle":
      return "stepping back and choosing a different plan";
    case "failing_check_loop":
      return "reading the failing output and fixing the code before running the check again";
    default:
      return "a different tool or different arguments";
  }
}

/** Same assistant text again and again is a chant, not progress. */
export function normalizeChant(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

export type CheckOutcome = "passed" | "failed" | "unknown";

/**
 * Reads a run_check result. The tool answers ok:true even when the check failed, so
 * the status lives in the JSON. Output cut by the size cap is no longer valid JSON;
 * the status is then read from the text, and "unknown" is never taken as a pass.
 */
export function readCheckOutcome(content: string): {
  outcome: CheckOutcome;
  status?: string | undefined;
  data?: { status: string; failures?: unknown } | undefined;
} {
  try {
    const data = JSON.parse(content) as { status?: unknown; failures?: unknown };
    if (typeof data.status === "string") {
      const failed =
        data.status === "failed" || data.status === "error" || data.status === "timeout";
      return {
        outcome: failed ? "failed" : "passed",
        status: data.status,
        data: { status: data.status, failures: data.failures },
      };
    }
  } catch {
    // fall through to the text scan
  }
  const m = /"status"\s*:\s*"(\w+)"/.exec(content);
  if (m?.[1]) {
    const failed = m[1] === "failed" || m[1] === "error" || m[1] === "timeout";
    return { outcome: failed ? "failed" : "passed", status: m[1] };
  }
  return { outcome: "unknown" };
}

export interface GuardCheckResult {
  triggered: boolean;
  blocked: boolean;
  reason?:
    | "repeated_action"
    | "consecutive_failures"
    | "repeating_cycle"
    | "failing_check_loop"
    | undefined;
  systemNotice?: string | undefined;
}

/**
 * Checks if the signature history contains an A/B or A/B/C repeating cycle.
 */
function detectRepeatingCycle(history: string[]): boolean {
  if (history.length >= 6) {
    // Check period 2: A, B, A, B, A, B (3 cycles)
    const n = history.length;
    if (
      history[n - 1] === history[n - 3] &&
      history[n - 3] === history[n - 5] &&
      history[n - 2] === history[n - 4] &&
      history[n - 4] === history[n - 6] &&
      history[n - 1] !== history[n - 2]
    ) {
      return true;
    }
  }
  if (history.length >= 6) {
    // Check period 3: A, B, C, A, B, C (2 cycles)
    const n = history.length;
    if (
      history[n - 1] === history[n - 4] &&
      history[n - 2] === history[n - 5] &&
      history[n - 3] === history[n - 6] &&
      (history[n - 1] !== history[n - 2] || history[n - 2] !== history[n - 3])
    ) {
      return true;
    }
  }
  return false;
}

export class DoomLoopGuard {
  private lastCallSignature: string | null = null;
  private identicalCallCount = 0;
  private consecutiveFailures = 0;
  private failingCheckCount = 0;
  private callHistory: string[] = [];
  private warningInjected = false;
  private calmCalls = 0;

  /**
   * Resets check count when files are modified so verification retry budget applies fairly.
   */
  recordFileModified(): void {
    this.failingCheckCount = 0;
  }

  /**
   * Evaluates a completed tool call for repetitive patterns or cascading failures.
   */
  recordCall(toolName: string, args: unknown, ok: boolean, resultKey?: string): GuardCheckResult {
    const isExempt = EXEMPT_TOOLS.has(toolName);
    // The result is part of the signature: the same read of a file that changed is progress.
    const signature = `${toolName}:${canonicalJson(args)}${resultKey ? `#${resultKey}` : ""}`;

    if (!isExempt) {
      if (signature === this.lastCallSignature) {
        this.identicalCallCount += 1;
      } else {
        this.lastCallSignature = signature;
        this.identicalCallCount = 1;
      }

      this.callHistory.push(signature);
      if (this.callHistory.length > 10) {
        this.callHistory.shift();
      }
    }

    if (!ok) {
      this.consecutiveFailures += 1;
      if (toolName === "run_check") {
        this.failingCheckCount += 1;
      }
    } else {
      this.consecutiveFailures = 0;
      if (toolName === "run_check") {
        this.failingCheckCount = 0;
      }
    }

    const isRepeated3x = !isExempt && this.identicalCallCount >= 3;
    const isConsecutiveFailures5x = this.consecutiveFailures >= 5;
    const isCycle = !isExempt && detectRepeatingCycle(this.callHistory);
    const isCheckLoop = this.failingCheckCount >= 3;

    if (isRepeated3x || isConsecutiveFailures5x || isCycle || isCheckLoop) {
      const reason = isRepeated3x
        ? "repeated_action"
        : isConsecutiveFailures5x
          ? "consecutive_failures"
          : isCheckLoop
            ? "failing_check_loop"
            : "repeating_cycle";

      this.calmCalls = 0;
      if (!this.warningInjected) {
        this.warningInjected = true;
        return {
          triggered: true,
          blocked: false,
          reason,
          systemNotice:
            "Repeated identical action or failure pattern detected. Stop, summarise what you have learned, and choose a different approach or ask the user.",
        };
      }
      return {
        triggered: true,
        blocked: true,
        reason,
      };
    }

    // A long calm stretch after a warning means the model recovered: warn again, do not stop.
    if (ok) this.calmCalls += 1;
    if (this.warningInjected && this.calmCalls >= CALM_CALLS_TO_FORGIVE) {
      this.warningInjected = false;
    }

    return {
      triggered: false,
      blocked: false,
    };
  }

  /** Successful, non-repeating calls since the last trigger. */
  get calmStreak(): number {
    return this.calmCalls;
  }

  reset(): void {
    this.calmCalls = 0;
    this.lastCallSignature = null;
    this.identicalCallCount = 0;
    this.consecutiveFailures = 0;
    this.failingCheckCount = 0;
    this.callHistory = [];
    this.warningInjected = false;
  }
}
