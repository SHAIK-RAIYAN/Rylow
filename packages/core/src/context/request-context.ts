import {
  isVolatileContextText,
  type SystemPart,
  VOLATILE_CONTEXT_CLOSE,
  VOLATILE_CONTEXT_OPEN,
} from "@rylow/ai";
import type { CanonicalMessage, RylowEvent, TaskLedger } from "@rylow/protocol";
import { compactToolResultsT0, projectNextTurnTokens, shouldTriggerT0 } from "./compaction-t0.js";
import { estimateMessagesTokens, estimateMessageTokens, estimateTokens } from "./estimator.js";
import { ledgerSystemText } from "./manager.js";

// ---------------------------------------------------------------------------
// Numbers (research: backend-context.md section 1-3). Every one is a default;
// callers may override.
// ---------------------------------------------------------------------------

/** Tool-output masking (T0) starts at this share of the effective window. */
export const T0_TRIGGER_SHARE = 0.6;
/** Summary compaction (T1) starts at this share of the effective window. */
export const T1_TRIGGER_SHARE = 0.8;
/** Compact at the latest when this many tokens (or a quarter of a small window) are left. */
export const FREE_TOKEN_FLOOR = 16_000;
/** Newest history kept verbatim by compaction. */
export const VERBATIM_TAIL_TOKENS = 15_000;
/** Newest tool output never masked, whatever its turn age. */
export const PROTECTED_TOOL_TOKENS = 20_000;
/** One tool result is cut to about this many tokens in a request (the executor's byte cap is similar). */
export const TOOL_RESULT_CAP_TOKENS = 8_000;
/** Repo map: default budget, multiplier before any file is in context, share of the window it may not pass. */
export const REPO_MAP_BASE_TOKENS = 1_000;
export const REPO_MAP_NO_FILES_FACTOR = 4;
export const REPO_MAP_MAX_WINDOW_SHARE = 0.08;
/** Masks are applied only when they free at least this much (Anthropic clear_at_least). */
export const CLEAR_AT_LEAST_TOKENS = 8_000;

export interface CompactionThresholds {
  /** Mask old tool results above this many request tokens. */
  t0: number;
  /** Summarize above this many request tokens. */
  t1: number;
}

/**
 * Trigger levels in request tokens. T1 is `t1Share` of the effective window,
 * but never closer than the free-space floor to the end (a quarter of the
 * window for small windows, so a 32k model still has room). T0 sits below T1.
 */
export function compactionThresholds(
  effective: number,
  opts: { t0Share?: number | undefined; t1Share?: number | undefined } = {},
): CompactionThresholds {
  const t1Share = opts.t1Share ?? T1_TRIGGER_SHARE;
  const floor = Math.min(FREE_TOKEN_FLOOR, Math.floor(effective * 0.25));
  const t1 = Math.floor(Math.min(effective * t1Share, effective - floor));
  const t0 = Math.floor(Math.min(effective * (opts.t0Share ?? T0_TRIGGER_SHARE), t1 * 0.9));
  return { t0, t1 };
}

/**
 * How many recent user turns to keep verbatim so that the kept tail holds about
 * `tailTokens` (at least `minTurns`). A token tail copes with one huge turn,
 * which "keep 3 turns" does not.
 */
export function recentTurnsForTail(
  messages: readonly CanonicalMessage[],
  tailTokens = VERBATIM_TAIL_TOKENS,
  minTurns = 1,
  calibration = 1,
): number {
  let tokens = 0;
  let turns = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as CanonicalMessage;
    tokens += estimateMessageTokens(m, calibration);
    if (m.role === "user" && !isVolatileMessage(m)) {
      turns++;
      if (tokens >= tailTokens) break;
    }
  }
  return Math.max(minTurns, turns);
}

function isVolatileMessage(m: CanonicalMessage): boolean {
  const b = m.content[0];
  return b?.type === "text" && isVolatileContextText(b.text);
}

// ---------------------------------------------------------------------------
// Persisted masks
// ---------------------------------------------------------------------------

/**
 * Tool results this session already replaced with a stub. They are replaced
 * the same way on every later request, so the request prefix stays byte-stable
 * and provider prompt caching keeps hitting. Save with `toJSON`, restore with
 * `MaskState.from`; a session resumed without it simply re-derives its masks
 * once (one cache rebuild).
 */
export class MaskState {
  private readonly stubs = new Map<string, string>();

  static from(record: Record<string, string> | undefined): MaskState {
    const s = new MaskState();
    for (const [k, v] of Object.entries(record ?? {})) s.stubs.set(k, v);
    return s;
  }

  get map(): ReadonlyMap<string, string> {
    return this.stubs;
  }

  get size(): number {
    return this.stubs.size;
  }

  /** Stores stubs not seen before and returns just those (the delta to persist). */
  remember(stubs: ReadonlyMap<string, string>): Record<string, string> {
    const added: Record<string, string> = {};
    for (const [k, v] of stubs) {
      if (this.stubs.has(k)) continue;
      this.stubs.set(k, v);
      added[k] = v;
    }
    return added;
  }

  /** Drops masks for results that are no longer in the history (after a compaction). */
  retainOnly(toolCallIds: ReadonlySet<string>): void {
    for (const k of this.stubs.keys()) if (!toolCallIds.has(k)) this.stubs.delete(k);
  }

  toJSON(): Record<string, string> {
    return Object.fromEntries(this.stubs);
  }
}

/**
 * Rebuilds a session's masks from its `context.masks` events (oldest first, so the
 * first stub for a tool call wins, as at run time). Call once when a session is
 * opened or resumed; it does nothing when the state already holds masks.
 */
export function restoreMaskState(events: readonly RylowEvent[], state: MaskState): void {
  if (state.size > 0) return;
  for (const evt of events) {
    if (evt.type === "context.masks") state.remember(new Map(Object.entries(evt.data.masks)));
  }
}

const maskStates = new WeakMap<object, MaskState>();

/** The mask state of a session object (created on first use, kept for the process lifetime). */
export function maskStateFor(session: object): MaskState {
  let s = maskStates.get(session);
  if (!s) {
    s = new MaskState();
    maskStates.set(session, s);
  }
  return s;
}

// ---------------------------------------------------------------------------
// Stale reads
// ---------------------------------------------------------------------------

const READ_TOOLS = new Set(["read_file"]);
const MUTATING_TOOLS = new Set(["edit_file", "write_file", "apply_patch", "delete_path"]);

function pathOf(args: unknown): string | undefined {
  const p = (args as { path?: unknown } | null | undefined)?.path;
  return typeof p === "string" ? p.replace(/\\/g, "/").replace(/^\.\//, "") : undefined;
}

/**
 * Reads whose file was changed by a later successful edit, write or patch: the
 * model would edit from text that no longer exists. Returns tool call id ->
 * stub text, to be masked whatever their size or age.
 */
export function findSupersededReads(messages: readonly CanonicalMessage[]): Map<string, string> {
  const calls = new Map<string, { name: string; path?: string | undefined }>();
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const b of m.content) {
      if (b.type === "tool_call") calls.set(b.id, { name: b.name, path: pathOf(b.args) });
    }
  }
  const lastReadIdsByPath = new Map<string, string[]>();
  const superseded = new Map<string, string>();
  for (const m of messages) {
    if (m.role !== "tool") continue;
    for (const b of m.content) {
      if (b.type !== "tool_result" || !b.ok) continue;
      const call = calls.get(b.toolCallId);
      if (!call?.path) continue;
      if (READ_TOOLS.has(call.name)) {
        const ids = lastReadIdsByPath.get(call.path) ?? [];
        ids.push(b.toolCallId);
        lastReadIdsByPath.set(call.path, ids);
      } else if (MUTATING_TOOLS.has(call.name)) {
        const ids = lastReadIdsByPath.get(call.path) ?? [];
        for (const id of ids) {
          superseded.set(
            id,
            `⟦superseded: ${call.path} was changed by ${call.name} after this read; read it again if needed⟧`,
          );
        }
        lastReadIdsByPath.delete(call.path);
      }
    }
  }
  return superseded;
}

// ---------------------------------------------------------------------------
// Request assembly
// ---------------------------------------------------------------------------

export interface VolatileContextInput {
  ledger: TaskLedger;
  /** Ranked repository map text (already headed). */
  repoMapBlock?: string | undefined;
  /** YYYY-MM-DD. */
  date?: string | undefined;
  gitBranch?: string | undefined;
  /** Extra per-turn lines (for example the git status summary). */
  extra?: string[] | undefined;
}

/** The text of the per-turn block: everything that changes between requests. */
export function buildVolatileText(input: VolatileContextInput): string {
  const env: string[] = [];
  if (input.date) env.push(`Date: ${input.date}`);
  if (input.gitBranch) env.push(`Git branch: ${input.gitBranch}`);
  for (const line of input.extra ?? []) env.push(line);
  return [
    env.length > 0 ? `## Environment now\n${env.map((l) => `- ${l}`).join("\n")}` : "",
    ledgerSystemText(input.ledger),
    input.repoMapBlock ?? "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Appends the volatile block as the last text block of the request. It rides
 * on the final user turn, or on a new user message when the history ends with
 * a tool result, so it sits after every cached block. Returns a new array; the
 * input messages are not modified.
 */
export function attachVolatileTail(
  messages: CanonicalMessage[],
  volatileText: string,
): CanonicalMessage[] {
  if (!volatileText.trim()) return messages;
  const block = {
    type: "text" as const,
    text: `${VOLATILE_CONTEXT_OPEN}\n${volatileText}\n${VOLATILE_CONTEXT_CLOSE}`,
  };
  const last = messages[messages.length - 1];
  if (last?.role === "user") {
    return [...messages.slice(0, -1), { ...last, content: [...last.content, block] }];
  }
  return [...messages, { role: "user", content: [block] }];
}

export interface MaskOptions {
  messages: CanonicalMessage[];
  maskState: MaskState;
  /** Tokens of the whole request now (system + tools + volatile + messages). */
  requestTokens: number;
  thresholds: CompactionThresholds;
  /** Mask regardless of the trigger (after a provider "too long" rejection, /compact). */
  force?: boolean | undefined;
  calibration?: number | undefined;
  recentTurns?: number | undefined;
  protectRecentTokens?: number | undefined;
  clearAtLeast?: number | undefined;
}

export interface MaskResult {
  messages: CanonicalMessage[];
  /** Stubs added by this call (tool call id -> text): persist them as a `context.masks` event. */
  added: Record<string, string>;
  /** Newly masked results this call (not counting earlier masks that were re-applied). */
  newlyMasked: number;
  tokensSaved: number;
}

/**
 * Masks old tool output for one request. Earlier masks and reads superseded by
 * an edit are always re-applied (cache-stable); new masks are added only when
 * the request is over the T0 trigger, outside the protected recent window, and
 * worth at least `clearAtLeast` tokens.
 */
export function maskOldToolResults(opts: MaskOptions): MaskResult {
  const cal = opts.calibration ?? 1;
  const triggered =
    opts.force ||
    shouldTriggerT0(
      projectNextTurnTokens(opts.requestTokens, recentToolSizes(opts.messages, cal)),
      opts.thresholds.t0,
      1,
    );
  const forcedStubs = findSupersededReads(opts.messages);
  const before = opts.maskState.size;
  const r = compactToolResultsT0(opts.messages, {
    recentTurns: opts.recentTurns ?? 4,
    calibration: cal,
    protectRecentTokens: opts.protectRecentTokens ?? PROTECTED_TOOL_TOKENS,
    // When not triggered nothing new may be masked: an infinite clearAtLeast does that.
    clearAtLeast: triggered
      ? opts.force
        ? 0
        : (opts.clearAtLeast ?? CLEAR_AT_LEAST_TOKENS)
      : Infinity,
    alreadyMasked: opts.maskState.map,
    forcedStubs,
  });
  const added = opts.maskState.remember(r.stubs);
  return {
    messages: r.messages,
    added,
    newlyMasked: opts.maskState.size - before,
    tokensSaved: r.tokensSaved,
  };
}

function recentToolSizes(messages: readonly CanonicalMessage[], cal: number, count = 5): number[] {
  const sizes: number[] = [];
  for (let i = messages.length - 1; i >= 0 && sizes.length < count; i--) {
    const m = messages[i];
    if (m?.role !== "tool") continue;
    for (const b of m.content) {
      if (b.type === "tool_result") {
        const body = typeof b.content === "string" ? b.content : JSON.stringify(b.content);
        sizes.unshift(estimateTokens(body, cal));
      }
    }
  }
  return sizes;
}

export interface BuildRequestContextInput extends VolatileContextInput {
  /** Static system prompt: prompt, instructions, skills, memory facts. Byte-stable across turns. */
  staticSystemText: string;
  messages: CanonicalMessage[];
  toolsJson: string;
  maskState: MaskState;
  effectiveTokens: number;
  thresholds?: CompactionThresholds | undefined;
  calibration?: number | undefined;
  force?: boolean | undefined;
  /** Largest single tool result sent, in tokens (default 8k). */
  maxResultTokens?: number | undefined;
}

export interface RequestContext {
  /** Cache-stable system blocks (static only). */
  system: SystemPart[];
  /** Masked history with the volatile block appended last. */
  messages: CanonicalMessage[];
  /** The masked history without the volatile block (what compaction decisions look at). */
  maskedMessages: CanonicalMessage[];
  volatileText: string;
  estimatedTokens: number;
  newlyMasked: number;
  /** New masks to persist (see MaskResult.added). */
  addedMasks: Record<string, string>;
  tokensSaved: number;
  thresholds: CompactionThresholds;
  /** True when a summary compaction (T1) should run before this request. */
  needsCompaction: boolean;
}

/**
 * The one place that orders a request for caching: static first (tools, then
 * the static system text), then the masked history, then the volatile tail
 * (date, branch, ledger, repo map). Also reports whether T1 is due.
 */
export function buildRequestContext(input: BuildRequestContextInput): RequestContext {
  const cal = input.calibration ?? 1;
  const thresholds = input.thresholds ?? compactionThresholds(input.effectiveTokens);
  const volatileText = buildVolatileText(input);
  const fixed =
    estimateTokens(input.staticSystemText, cal) +
    estimateTokens(input.toolsJson, cal) +
    estimateTokens(volatileText, cal);
  const requestTokens = fixed + estimateMessagesTokens(input.messages, cal);
  const capped = capToolResultTokens(
    input.messages,
    input.maxResultTokens ?? TOOL_RESULT_CAP_TOKENS,
    cal,
  );
  const masked = maskOldToolResults({
    messages: capped,
    maskState: input.maskState,
    requestTokens,
    thresholds,
    force: input.force,
    calibration: cal,
  });
  const estimatedTokens = fixed + estimateMessagesTokens(masked.messages, cal);
  const freeLeft = input.effectiveTokens - estimatedTokens;
  return {
    system: [{ text: input.staticSystemText, cacheHint: true }],
    messages: attachVolatileTail(masked.messages, volatileText),
    maskedMessages: masked.messages,
    volatileText,
    estimatedTokens,
    newlyMasked: masked.newlyMasked,
    addedMasks: masked.added,
    tokensSaved: masked.tokensSaved,
    thresholds,
    needsCompaction:
      Boolean(input.force) ||
      estimatedTokens > thresholds.t1 ||
      freeLeft < Math.min(FREE_TOKEN_FLOOR, Math.floor(input.effectiveTokens * 0.25)),
  };
}

// ---------------------------------------------------------------------------
// Cache hit metric
// ---------------------------------------------------------------------------

export interface CacheUsage {
  inputTokens: number;
  cacheReadTokens?: number | undefined;
  cacheWriteTokens?: number | undefined;
}

export interface CacheStats {
  /** cache_read / (cache_read + cache_write + uncached input); null when nothing was sent. */
  hitRate: number | null;
  /** The previous request's prefix was long enough to cache yet this read was under half of it. */
  unexpectedMiss: boolean;
}

/**
 * Hit rate of one request. `inputTokens` is the provider's count of NON-cached
 * input; pass `previousPrefixTokens` (and whether this turn was an expected
 * rebuild, for example right after a compaction) to flag a surprising miss.
 */
export function cacheStats(
  usage: CacheUsage,
  opts: { previousPrefixTokens?: number; expectedRebuild?: boolean; minCacheable?: number } = {},
): CacheStats {
  const read = usage.cacheReadTokens ?? 0;
  const write = usage.cacheWriteTokens ?? 0;
  const total = read + write + usage.inputTokens;
  const hitRate = total > 0 ? read / total : null;
  const prev = opts.previousPrefixTokens ?? 0;
  const unexpectedMiss =
    !opts.expectedRebuild && prev >= (opts.minCacheable ?? 1024) && read < prev * 0.5;
  return { hitRate, unexpectedMiss };
}

// ---------------------------------------------------------------------------
// Result cap
// ---------------------------------------------------------------------------

/**
 * Cuts any single tool result above `maxTokens` to head (40%) and tail (60%,
 * where errors and summaries sit) with a note that names the artifact when
 * there is one. A pure function of the content, so the same result is cut the
 * same way on every request and the cached prefix is not disturbed. Returns the
 * input array when nothing needed cutting.
 */
export function capToolResultTokens(
  messages: CanonicalMessage[],
  maxTokens = TOOL_RESULT_CAP_TOKENS,
  calibration = 1,
): CanonicalMessage[] {
  // Characters kept per token budget; conservative for code and JSON.
  const CHARS_PER_TOKEN = 3.2;
  let out: CanonicalMessage[] | undefined;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i] as CanonicalMessage;
    if (m.role !== "tool") continue;
    let content: CanonicalMessage["content"] | undefined;
    for (let j = 0; j < m.content.length; j++) {
      const b = m.content[j];
      if (b?.type !== "tool_result" || typeof b.content !== "string") continue;
      if (b.content.startsWith("⟦")) continue; // already a stub
      const tokens = estimateTokens(b.content, calibration);
      if (tokens <= maxTokens) continue;
      const budgetChars = Math.floor((maxTokens / Math.max(calibration, 0.6)) * CHARS_PER_TOKEN);
      const head = Math.floor(budgetChars * 0.4);
      const tail = budgetChars - head;
      const omitted = estimateTokens(b.content.slice(head, b.content.length - tail), calibration);
      const how = b.artifactId
        ? `read_artifact id=${b.artifactId}`
        : `rerun with a narrower request`;
      const cut = `${b.content.slice(0, head)}\n…[about ${omitted} tokens omitted; ${how}]…\n${b.content.slice(b.content.length - tail)}`;
      content = content ?? m.content.slice();
      content[j] = { ...b, content: cut };
    }
    if (content) {
      out = out ?? messages.slice();
      out[i] = { ...m, content };
    }
  }
  return out ?? messages;
}

// ---------------------------------------------------------------------------
// Repo map personalization
// ---------------------------------------------------------------------------

/**
 * Repo map budget in tokens: about 1k, x4 while no file is in context yet (the
 * map is then the model's only orientation), never above 8% of the effective window.
 */
export function repoMapTokenBudget(effectiveTokens: number, hasFilesInContext: boolean): number {
  const want = REPO_MAP_BASE_TOKENS * (hasFilesInContext ? 1 : REPO_MAP_NO_FILES_FACTOR);
  return Math.max(200, Math.min(want, Math.floor(effectiveTokens * REPO_MAP_MAX_WINDOW_SHARE)));
}

/**
 * Files this session touched (read, edited, written, patched) from the history
 * and the ledger: the seeds for the per-turn repo map ranking.
 */
export function sessionFilePaths(
  messages: readonly CanonicalMessage[],
  ledger: TaskLedger,
): string[] {
  const seen = new Set<string>();
  for (const f of ledger.filesChanged) seen.add(f.path);
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const b of m.content) {
      if (b.type !== "tool_call") continue;
      const p = pathOf(b.args);
      if (p) seen.add(p);
    }
  }
  return [...seen];
}
