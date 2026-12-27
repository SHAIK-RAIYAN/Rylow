import type { CanonicalMessage, ToolResultBlock } from "@rylow/protocol";
import { estimateTokens } from "./estimator.js";

export interface CompactT0Options {
  recentTurns?: number | undefined;
  minTokensToElide?: number | undefined;
  calibration?: number | undefined;
  /**
   * Newest tool-output tokens that are never masked, whatever their turn age
   * (OpenCode protects ~40k, Anthropic keeps the last 3 results). Default 0.
   */
  protectRecentTokens?: number | undefined;
  /**
   * Masks are applied only when they free at least this many tokens
   * (Anthropic clear_at_least): a tiny gain is not worth moving the cached
   * prefix. Results already in `alreadyMasked` never count. Default 0.
   */
  clearAtLeast?: number | undefined;
  /**
   * Results masked on an earlier request (tool call id -> exact stub text).
   * They are masked again, byte for byte, so the prompt prefix stays stable.
   */
  alreadyMasked?: ReadonlyMap<string, string> | undefined;
  /** Extra forced masks (tool call id -> stub), e.g. reads superseded by an edit. */
  forcedStubs?: ReadonlyMap<string, string> | undefined;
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
  /** Every stub in the returned messages (tool call id -> text): store it to keep masks stable. */
  stubs: Map<string, string>;
}

/** An error text clipped to its first line, so a failed 40 KB build log still shrinks. */
function clipError(error: string | undefined): string {
  const first = (error ?? "failed").split(/\r?\n/, 1)[0] ?? "failed";
  return first.length > 120 ? `${first.slice(0, 120)}…` : first;
}

/** The text that replaces a masked tool result. Names how to get the full output back. */
export function buildT0Stub(
  block: { name: string; ok: boolean; error?: string | undefined; artifactId?: string | undefined },
  eventId: string,
  tokens: number,
): string {
  const statusStr = block.ok ? "ok" : `error: ${clipError(block.error)}`;
  const tokStr = tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : `${tokens}`;
  const how = block.artifactId
    ? `read_artifact id=${block.artifactId}, or recall id=${eventId}`
    : `recall id=${eventId}`;
  return `⟦elided: ${block.name} → ${statusStr} (${tokStr} tok). ${how}⟧`;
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
  const protectTokens = options?.protectRecentTokens ?? 0;
  const clearAtLeast = options?.clearAtLeast ?? 0;
  const already = options?.alreadyMasked;
  const forced = options?.forcedStubs;

  interface Candidate {
    msgIndex: number;
    blockIndex: number;
    block: ToolResultBlock;
    eventId: string;
    tokens: number;
    stub: string;
    /** Masked before or forced: applied whatever the savings. */
    sticky: boolean;
  }
  const candidates: Candidate[] = [];

  // Count turns from the end of messages to determine age (an assistant message ends a turn).
  // Newest-first, so protected tokens accumulate from the most recent results.
  let turnsFromEnd = 0;
  let protectedSoFar = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg) continue;
    if (msg.role === "assistant") turnsFromEnd++;
    if (msg.role !== "tool" || !Array.isArray(msg.content)) continue;

    for (let j = msg.content.length - 1; j >= 0; j--) {
      const block = msg.content[j];
      if (!block || block.type !== "tool_result") continue;
      const eventId = msg.id ?? "evt_unknown";
      const prior = already?.get(block.toolCallId) ?? forced?.get(block.toolCallId);
      if (prior !== undefined) {
        if (block.content !== prior) {
          const rawContent =
            typeof block.content === "string" ? block.content : JSON.stringify(block.content);
          candidates.push({
            msgIndex: i,
            blockIndex: j,
            block,
            eventId,
            tokens: estimateTokens(rawContent, cal),
            stub: prior,
            sticky: true,
          });
        }
        continue;
      }
      const rawContent =
        typeof block.content === "string" ? block.content : JSON.stringify(block.content);
      const origTokens = estimateTokens(rawContent, cal);
      // Results inside the protected tail stay verbatim; so does everything in recent turns.
      if (protectedSoFar < protectTokens) {
        protectedSoFar += origTokens;
        continue;
      }
      if (turnsFromEnd < recentTurns || origTokens < minTokens) continue;
      candidates.push({
        msgIndex: i,
        blockIndex: j,
        block,
        eventId,
        tokens: origTokens,
        stub: buildT0Stub(block, eventId, origTokens),
        sticky: false,
      });
    }
  }

  let reclaim = 0;
  for (const c of candidates) {
    if (!c.sticky) reclaim += c.tokens - estimateTokens(c.stub, cal);
  }
  const applyNew = reclaim >= clearAtLeast;

  // Copy on write: only messages that hold a masked result are cloned.
  const out = messages.slice();
  const cloned = new Set<number>();
  const elidedResults: ElidedToolResult[] = [];
  const stubs = new Map<string, string>();
  let totalSaved = 0;

  for (const c of candidates) {
    if (!c.sticky && !applyNew) continue;
    const orig = out[c.msgIndex] as CanonicalMessage;
    let msg = orig;
    if (!cloned.has(c.msgIndex)) {
      msg = { ...orig, content: orig.content.slice() };
      out[c.msgIndex] = msg;
      cloned.add(c.msgIndex);
    } else {
      msg = orig;
    }
    msg.content[c.blockIndex] = { ...c.block, content: c.stub };
    stubs.set(c.block.toolCallId, c.stub);
    const newTokens = estimateTokens(c.stub, cal);
    const saved = c.tokens - newTokens;
    totalSaved += Math.max(0, saved);
    elidedResults.push({
      toolCallId: c.block.toolCallId,
      toolName: c.block.name,
      originalTokens: c.tokens,
      newTokens,
      tokensSaved: saved,
      eventId: c.eventId,
    });
  }

  return { messages: out, elidedResults, tokensSaved: totalSaved, stubs };
}
