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

export interface GuardCheckResult {
  triggered: boolean;
  blocked: boolean;
  systemNotice?: string | undefined;
}

export class DoomLoopGuard {
  private lastCallSignature: string | null = null;
  private identicalCallCount = 0;
  private consecutiveFailures = 0;
  private warningInjected = false;

  /**
   * Evaluates a completed tool call for repetitive patterns or cascading failures.
   */
  recordCall(toolName: string, args: unknown, ok: boolean): GuardCheckResult {
    const signature = `${toolName}:${canonicalJson(args)}`;

    if (signature === this.lastCallSignature) {
      this.identicalCallCount += 1;
    } else {
      this.lastCallSignature = signature;
      this.identicalCallCount = 1;
    }

    if (!ok) {
      this.consecutiveFailures += 1;
    } else {
      this.consecutiveFailures = 0;
    }

    const isRepeated3x = this.identicalCallCount >= 3;
    const isConsecutiveFailures5x = this.consecutiveFailures >= 5;

    if (isRepeated3x || isConsecutiveFailures5x) {
      if (!this.warningInjected) {
        this.warningInjected = true;
        return {
          triggered: true,
          blocked: false,
          systemNotice:
            "Repeated identical action detected. Stop, summarise what you have learned, and choose a different approach or ask the user.",
        };
      }
      return {
        triggered: true,
        blocked: true,
      };
    }

    return {
      triggered: false,
      blocked: false,
    };
  }

  reset(): void {
    this.lastCallSignature = null;
    this.identicalCallCount = 0;
    this.consecutiveFailures = 0;
    this.warningInjected = false;
  }
}
