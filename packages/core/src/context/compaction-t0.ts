import type { CanonicalMessage } from "@rylow/protocol";
import { estimateTokens } from "./estimator.js";

export interface CompactT0Options {
  recentTurns?: number | undefined;
  minTokensToElide?: number | undefined;
  calibration?: number | undefined;
}

export interface ElidedToolResult {
  toolCallId: string;
  toolName: string;
  originalTokens: number;
  newTokens: number;
  tokensSaved: number;
  eventId: string;
}

export interface CompactT0Result {
  messages: CanonicalMessage[];
  elidedResults: ElidedToolResult[];
  tokensSaved: number;
}

/**
 * Calculates median of numbers array.
 */
export function calculateMedian(numbers: number[]): number {
  if (numbers.length === 0) return 0;
  const sorted = [...numbers].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    const left = sorted[mid - 1] ?? 0;
    const right = sorted[mid] ?? 0;
    return Math.round((left + right) / 2);
  }
  return sorted[mid] ?? 0;
}

/**
 * Estimates projected input tokens for the next turn:
 * Current input tokens + median of last 5 tool outputs (LONG_SESSIONS §3).
 */
export function projectNextTurnTokens(
  currentInputTokens: number,
  recentToolOutputTokens: number[],
): number {
  const lastFive = recentToolOutputTokens.slice(-5);
  const medianToolOutput = calculateMedian(lastFive);
  return currentInputTokens + medianToolOutput;
}

/**
 * Returns whether compaction T0 should trigger:
 * Projected tokens P > compactAt * effectiveBudget (default 0.75 * effective).
 */
export function shouldTriggerT0(
  projectedTokens: number,
  effectiveBudget: number,
  compactAt = 0.75,
): boolean {
  if (effectiveBudget <= 0) return false;
  return projectedTokens > compactAt * effectiveBudget;
}

/**
 * Performs T0 tool-output clearing (no model call, lossless durability).
 * Replaces tool outputs older than recentTurns turns that exceed minTokensToElide with:
 * `⟦elided: <name> → <status> (<tokens> tok). recall id=<eventId>⟧`
 *
 * Maintains call-result pairs without splitting. Full output remains in events.jsonl.
 */
export function compactToolResultsT0(
  messages: CanonicalMessage[],
  options?: CompactT0Options,
): CompactT0Result {
  const recentTurns = options?.recentTurns ?? 6;
  const minTokens = options?.minTokensToElide ?? 200;
  const cal = options?.calibration ?? 1.0;

  // Clone messages to ensure immutability
  const cloned: CanonicalMessage[] = JSON.parse(JSON.stringify(messages));
  const elidedResults: ElidedToolResult[] = [];
  let totalSaved = 0;

  // Count turns from the end of messages to determine age
  // A turn boundary occurs at assistant messages
  let turnsFromEnd = 0;
  for (let i = cloned.length - 1; i >= 0; i--) {
    const msg = cloned[i];
    if (!msg) continue;

    if (msg.role === "assistant") {
      turnsFromEnd++;
    }

    // Only inspect tool results in turns older than recentTurns
    if (msg.role === "tool" && turnsFromEnd >= recentTurns) {
      if (Array.isArray(msg.content)) {
        for (let j = 0; j < msg.content.length; j++) {
          const block = msg.content[j];
          if (block && block.type === "tool_result") {
            const rawContent =
              typeof block.content === "string" ? block.content : JSON.stringify(block.content);

            const origTokens = estimateTokens(rawContent, cal);
            if (origTokens >= minTokens) {
              const eventId = msg.id ?? "evt_unknown";
              const statusStr = block.ok ? "ok" : `error: ${block.error ?? "failed"}`;
              const tokStr =
                origTokens >= 1000 ? `${(origTokens / 1000).toFixed(1)}k` : `${origTokens}`;

              const stubText = `⟦elided: ${block.name} → ${statusStr} (${tokStr} tok). recall id=${eventId}⟧`;
              block.content = stubText;

              const newTokens = estimateTokens(stubText, cal);
              const saved = origTokens - newTokens;
              totalSaved += saved;

              elidedResults.push({
                toolCallId: block.toolCallId,
                toolName: block.name,
                originalTokens: origTokens,
                newTokens,
                tokensSaved: saved,
                eventId,
              });
            }
          }
        }
      }
    }
  }

  return {
    messages: cloned,
    elidedResults,
    tokensSaved: totalSaved,
  };
}
