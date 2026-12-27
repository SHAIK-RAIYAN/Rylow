import { UNKNOWN_CONTEXT_WINDOW } from "@rylow/ai";
import {
  type CanonicalMessage,
  type CompactionSummary,
  generateEventId,
  type RylowEvent,
  renderSummaryMarkdown,
  type TaskLedger,
} from "@rylow/protocol";
import { isSecretPath, redactSecrets } from "@rylow/sandbox";
import { isSafeCompactionCut, SUMMARY_PREFIX } from "../session/fold.js";
import type { SessionStore } from "../session/store.js";
import type { ContextBudgeterSettings } from "./budgeter.js";
import {
  type CompactionT1Config,
  executeCompactionT1,
  type SummarizerFn,
} from "./compaction-t1.js";
import { reattachWorkingSetT2 } from "./compaction-t2.js";
import { estimateMessagesTokens, estimateTokens } from "./estimator.js";
import { renderLedgerMarkdown } from "./ledger.js";

export type ContextCompactedData = Extract<RylowEvent, { type: "context.compacted" }>["data"];

/** Share of the window a request may fill (5% safety margin, CONTEXT_ENGINEERING §3.2). */
const WINDOW_MARGIN = 0.95;
/** Tool-output stubbing (T0) starts here, as a share of the effective window. */
export const T0_SHARE = 0.7;
/** Summary compaction (T1) starts here unless settings.context.compactAt says otherwise. */
export const DEFAULT_T1_SHARE = 0.85;

/**
 * Tokens a request may use: the model's real window (capped by
 * settings.context.maxTokens) minus the output reserve, minus a 5% margin.
 */
export function effectiveWindow(
  model: { contextWindow?: number | null | undefined },
  maxOutputTokens: number,
  settings?: ContextBudgeterSettings,
): number {
  const real = model.contextWindow ?? UNKNOWN_CONTEXT_WINDOW;
  const window = settings?.maxTokens ? Math.min(real, settings.maxTokens) : real;
  return Math.max(1000, Math.floor((window - maxOutputTokens) * WINDOW_MARGIN));
}

export interface CompactSessionOptions {
  session: SessionStore;
  summarizer: SummarizerFn;
  workspaceRoot: string;
  /** Recent turns kept verbatim (default 3). */
  recentTurns?: number | undefined;
  /** Aborts the summarizer call (Ctrl+C). */
  signal?: AbortSignal | undefined;
  /** Extra emphasis for the summarizer (/compact <focus>). */
  focus?: string | undefined;
  /** Tokens of the request outside the messages (system, tools, ledger). */
  baseTokens?: number | undefined;
  workingSetMaxTokens?: number | undefined;
  /** Records the context.compacted event (append + UI notification). */
  emit: (data: ContextCompactedData) => Promise<void>;
}

export interface CompactSessionResult {
  beforeTokens: number;
  afterTokens: number;
  turns: number;
  /** True when the model's answer was unusable twice and the ledger summary was used. */
  fallbackUsed: boolean;
  warnings: string[];
}

function renderWorkingSet(
  files: Array<{ path: string; content: string; truncated: boolean }>,
): string {
  if (files.length === 0) return "";
  const parts = ["## Working set (read fresh from disk when the history was compacted)"];
  for (const f of files) {
    parts.push(`### ${f.path}${f.truncated ? " (truncated around the area of interest)" : ""}`);
    parts.push("```", f.content, "```");
  }
  return parts.join("\n");
}

/**
 * Tier 1 + 2 compaction of a live session: summarizes the oldest uncompacted
 * turns with the model, then records ONE context.compacted event that makes
 * fold replace those messages with the summary (plus a fresh working set).
 * Returns null when there is nothing old enough to compact. Throws (history
 * untouched) when the summarizer call fails or the cut would split a tool pair.
 */
export async function compactSession(
  opts: CompactSessionOptions,
): Promise<CompactSessionResult | null> {
  const state = opts.session.getState();
  const previousSummaries: CompactionSummary[] = state.summaries ?? [];
  const config: CompactionT1Config = { recentTurns: opts.recentTurns ?? 3, focus: opts.focus };
  const result = await executeCompactionT1({
    events: opts.session.getEvents(),
    ledger: state.ledger,
    summarizer: opts.summarizer,
    previousSummaries,
    config,
    signal: opts.signal,
  });
  if (!result) return null;

  const messages = state.messages;
  const spanIds = new Set(result.span.eventIds);
  let first = -1;
  let last = -1;
  messages.forEach((m, i) => {
    if (m.id && spanIds.has(m.id)) {
      if (first < 0) first = i;
      last = i;
    }
  });
  if (first < 0) return null;
  // A summary from an earlier compaction leads the history: fold it in.
  const lead = messages[0];
  const leadIsSummary =
    lead?.id !== undefined &&
    state.compactions.some((c) => c.id === lead.id && c.tier === "T1" && c.summaryText);
  const fromIdx = leadIsSummary && first > 0 ? 0 : first;
  if (!isSafeCompactionCut(messages, fromIdx, last)) {
    throw new Error(
      "COMPACTION_UNSAFE_CUT: the selected span would split a tool call from its result; history left unchanged.",
    );
  }
  const spanFrom = messages[fromIdx]?.id;
  const spanTo = messages[last]?.id;
  if (!spanFrom || !spanTo) return null;

  const warnings = [...result.warnings];
  let workingSet = "";
  try {
    const safeLedger = {
      ...state.ledger,
      filesChanged: state.ledger.filesChanged.filter((f) => !isSecretPath(f.path)),
    };
    const ws = await reattachWorkingSetT2({
      workspaceRoot: opts.workspaceRoot,
      ledger: safeLedger,
      summary: result.summary,
      maxFiles: 5,
      workingSetMaxTokens: opts.workingSetMaxTokens ?? 6000,
    });
    workingSet = renderWorkingSet(ws.files.filter((f) => !isSecretPath(f.path)));
  } catch (err) {
    warnings.push(`Working set not re-attached: ${err instanceof Error ? err.message : err}`);
  }

  const summaryMarkdown = redactSecrets(
    [...result.allSummaries.map(renderSummaryMarkdown), workingSet]
      .filter(Boolean)
      .join("\n\n---\n\n"),
  );

  const base = opts.baseTokens ?? 0;
  const summaryMessage: CanonicalMessage = {
    id: generateEventId(),
    role: "user",
    content: [{ type: "text", text: `${SUMMARY_PREFIX}${summaryMarkdown}` }],
  };
  const beforeTokens = base + estimateMessagesTokens(messages);
  const afterTokens =
    base +
    estimateMessagesTokens([
      ...messages.slice(0, fromIdx),
      summaryMessage,
      ...messages.slice(last + 1),
    ]);

  await opts.emit({
    tier: "T1",
    beforeTokens,
    afterTokens,
    spanFromEventId: spanFrom,
    spanToEventId: spanTo,
    summaryMarkdown,
    summaries: result.allSummaries,
  });

  return {
    beforeTokens,
    afterTokens,
    turns: result.span.turns,
    fallbackUsed: result.fallbackUsed,
    warnings,
  };
}

/** Rough token cost of a system prompt plus tool definitions. */
export function estimateFixedTokens(systemText: string, toolsJson: string): number {
  return estimateTokens(systemText) + estimateTokens(toolsJson);
}

/** Token sizes of the most recent tool results (feeds the T0 projection). */
export function recentToolOutputTokens(messages: readonly CanonicalMessage[], count = 5): number[] {
  const sizes: number[] = [];
  for (let i = messages.length - 1; i >= 0 && sizes.length < count; i--) {
    const m = messages[i];
    if (m?.role !== "tool") continue;
    for (const block of m.content) {
      if (block.type === "tool_result") {
        const body =
          typeof block.content === "string" ? block.content : JSON.stringify(block.content);
        sizes.unshift(estimateTokens(body));
      }
    }
  }
  return sizes;
}

/**
 * The second system block: the task ledger (objective, plan, files changed,
 * checks, constraints). Empty when the ledger holds nothing yet.
 */
export function ledgerSystemText(ledger: TaskLedger): string {
  const hasContent =
    ledger.objective ||
    ledger.plan.length > 0 ||
    ledger.filesChanged.length > 0 ||
    ledger.checks.length > 0 ||
    ledger.constraints.length > 0 ||
    ledger.decisions.length > 0 ||
    ledger.blockers.length > 0;
  if (!hasContent) return "";
  return `## Task ledger (kept by Rylow from the session record; authoritative after any compaction)\n${renderLedgerMarkdown(ledger)}`;
}

/** Appends a context.compacted event to the session (for callers outside the loop). */
export async function appendCompactedEvent(
  session: SessionStore,
  data: ContextCompactedData,
): Promise<void> {
  await session.append({
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session: session.sessionId,
    agent: "main",
    type: "context.compacted",
    data,
  });
}
