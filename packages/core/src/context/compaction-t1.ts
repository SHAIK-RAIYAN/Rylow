import {
  type CompactionSummary,
  compactionSummarySchema,
  generateCompactionId,
  type RylowEvent,
  renderSummaryMarkdown,
  summaryRefSchema,
  type TaskLedger,
} from "@rylow/protocol";
import { estimateTokens } from "./estimator.js";

/** Keeps only refs the summary schema accepts (event ids or path:line). */
function validRefs(refs: readonly string[] | undefined): string[] {
  return (refs ?? []).filter((r) => summaryRefSchema.safeParse(r).success);
}

import { SummarizerTransportError } from "./summarizer.js";

export interface CompactionSpan {
  from: string;
  to: string;
  fromTurn: number;
  toTurn: number;
  turns: number;
  tokensBefore: number;
  eventIds: string[];
}

export interface CompactionT1Config {
  recentTurns?: number | undefined; // default 3: preserve most recent N turns outside compaction
  maxSummaries?: number | undefined; // default 4: merge oldest 2 when count reaches maxSummaries
  focus?: string | undefined; // optional focus hint (from /compact [focus])
}

export type SummarizerFn = (input: {
  prompt: string;
  span: {
    from: string;
    to: string;
    turns: number;
    tokensBefore: number;
  };
  ledger?: TaskLedger | undefined;
  events?: readonly RylowEvent[] | RylowEvent[] | undefined;
  focus?: string | undefined;
  previousSummaries?: CompactionSummary[] | undefined;
  validationError?: string | undefined;
  /** Aborts the model call (Ctrl+C during /compact or auto-compaction). */
  signal?: AbortSignal | undefined;
}) => Promise<string>;

/** A summarizer that throws did not produce an answer to validate: fail, never fall back. */
async function callSummarizer(
  fn: SummarizerFn,
  input: Parameters<SummarizerFn>[0],
): Promise<string> {
  try {
    return await fn(input);
  } catch (err) {
    if (err instanceof SummarizerTransportError) throw err;
    throw new SummarizerTransportError(
      `The summarizer failed: ${err instanceof Error ? err.message : String(err)}`,
      err,
    );
  }
}

export interface ExecuteCompactionT1Options {
  events: readonly RylowEvent[] | RylowEvent[];
  ledger: TaskLedger;
  summarizer: SummarizerFn;
  previousSummaries?: CompactionSummary[] | undefined;
  config?: CompactionT1Config | undefined;
  signal?: AbortSignal | undefined;
}

export interface CompactionT1Result {
  summary: CompactionSummary;
  allSummaries: CompactionSummary[];
  renderedMarkdown: string;
  span: CompactionSpan;
  warnings: string[];
  retried: boolean;
  fallbackUsed: boolean;
  tokensSaved: number;
}

/**
 * Partitions event stream into turns and selects the oldest uncompacted span
 * ending at the turn boundary before `recentTurns`.
 */
export function selectT1Span(
  events: readonly RylowEvent[] | RylowEvent[],
  options: {
    recentTurns?: number | undefined;
    lastCompactedEventId?: string | undefined;
  } = {},
): CompactionSpan | null {
  const recentTurns = options.recentTurns ?? 3;

  // Group events by turn
  // If turn.started / turn.completed events exist, use their turn index.
  // Otherwise, group by user.message events.
  interface TurnGroup {
    turnIndex: number;
    eventIds: string[];
    startEventId: string;
    endEventId: string;
    /** False while the group only holds events seen before its turn.started. */
    started?: boolean;
  }

  const turns: TurnGroup[] = [];
  let currentTurn = null as TurnGroup | null;
  let turnCounter = 0;

  for (const evt of events) {
    if (evt.type === "turn.started") {
      // The prompt that opens a turn arrives just before its turn.started:
      // it belongs to this turn, not to a turn of its own.
      const leading: TurnGroup | null =
        currentTurn && currentTurn.started !== true ? currentTurn : null;
      if (currentTurn && currentTurn.eventIds.length > 0 && !leading) {
        turns.push(currentTurn);
      }
      if (!leading) turnCounter++;
      currentTurn = {
        turnIndex: turnCounter,
        eventIds: [...(leading?.eventIds ?? []), evt.id],
        startEventId: leading?.startEventId ?? evt.id,
        endEventId: evt.id,
        started: true,
      };
    } else if (evt.type === "user.message") {
      if (!currentTurn) {
        turnCounter++;
        currentTurn = {
          turnIndex: turnCounter,
          eventIds: [evt.id],
          startEventId: evt.id,
          endEventId: evt.id,
        };
      } else {
        currentTurn.eventIds.push(evt.id);
        currentTurn.endEventId = evt.id;
      }
    } else if (evt.type === "turn.completed") {
      if (currentTurn) {
        currentTurn.eventIds.push(evt.id);
        currentTurn.endEventId = evt.id;
        turns.push(currentTurn);
        currentTurn = null;
      }
    } else {
      if (!currentTurn) {
        turnCounter++;
        currentTurn = {
          turnIndex: turnCounter,
          eventIds: [evt.id],
          startEventId: evt.id,
          endEventId: evt.id,
        };
      } else {
        currentTurn.eventIds.push(evt.id);
        currentTurn.endEventId = evt.id;
      }
    }
  }

  if (currentTurn && currentTurn.eventIds.length > 0) {
    turns.push(currentTurn);
  }

  if (turns.length === 0) {
    return null;
  }

  // Filter out turns that were already compacted
  let startIndex = 0;
  if (options.lastCompactedEventId) {
    const lastId = options.lastCompactedEventId;
    const idx = turns.findIndex((t) => t.eventIds.includes(lastId));
    if (idx !== -1) {
      startIndex = idx + 1;
    }
  }

  const uncompactedTurns = turns.slice(startIndex);
  // We must leave at least `recentTurns` turns outside compaction
  const candidateTurnsCount = uncompactedTurns.length - recentTurns;
  if (candidateTurnsCount <= 0) {
    return null;
  }

  const selectedTurns = uncompactedTurns.slice(0, candidateTurnsCount);
  const firstTurn = selectedTurns[0];
  const lastTurn = selectedTurns[selectedTurns.length - 1];
  if (!firstTurn || !lastTurn) {
    return null;
  }

  const spanEventIds = selectedTurns.flatMap((t) => t.eventIds);
  const fromEventId = firstTurn.startEventId;
  const toEventId = lastTurn.endEventId;

  // Calculate tokens of all events in the span
  let totalChars = 0;
  const spanIdSet = new Set(spanEventIds);
  for (const evt of events) {
    if (spanIdSet.has(evt.id)) {
      totalChars += JSON.stringify(evt).length;
    }
  }
  const tokensBefore = Math.ceil(totalChars / 3.6);

  return {
    from: fromEventId,
    to: toEventId,
    fromTurn: firstTurn.turnIndex,
    toTurn: lastTurn.turnIndex,
    turns: selectedTurns.length,
    tokensBefore,
    eventIds: spanEventIds,
  };
}

/**
 * Builds the summarizer instruction prompt.
 */
export function buildSummarizerPrompt(options: {
  span: CompactionSpan;
  ledger: TaskLedger;
  focus?: string | undefined;
  previousSummaries?: CompactionSummary[] | undefined;
  validationError?: string | undefined;
}): string {
  const parts: string[] = [
    "You are Rylow's context compaction summarizer.",
    "Your task is to summarize the oldest contiguous span of conversation history into a structured JSON CompactionSummary object.",
    "",
    "Rules:",
    "1. Preserve exact identifiers: file paths, symbols, error messages, package names, versions, and numbers.",
    "2. Every 'refs' entry MUST be a valid event ID from the span or previous summaries, or a valid 'path:line' reference.",
    "3. Never invent facts. If something is unknown or unverified, record it in 'uncertain'.",
    "4. Output strictly valid JSON matching the CompactionSummary schema with no surrounding prose or markdown fences.",
  ];

  if (options.focus) {
    parts.push(
      `\nSpecial focus requested by user: "${options.focus}". Emphasize aspects relevant to this focus.`,
    );
  }

  if (options.validationError) {
    parts.push(
      `\nIMPORTANT: Your previous attempt was rejected with schema errors:\n${options.validationError}\nPlease fix all listed errors.`,
    );
  }

  parts.push(
    "\nSpan details:",
    `Turns: ${options.span.turns} (${options.span.from}..${options.span.to})`,
    `Current Task Objective: ${options.ledger.objective || "General coding task"}`,
  );

  return parts.join("\n");
}

/**
 * Validates candidate summary against schema, removes dangling refs,
 * cross-checks against deterministic task ledger (ledger wins),
 * and detects contradictions with existing decisions.
 */
export function validateAndCrossCheckSummary(
  rawCandidate: unknown,
  options: {
    span: CompactionSpan;
    ledger: TaskLedger;
    validEventIds: Set<string>;
    previousSummaries?: CompactionSummary[] | undefined;
  },
): { summary: CompactionSummary; warnings: string[] } {
  const warnings: string[] = [];

  // 1. Schema parse
  const parsed = compactionSummarySchema.parse(rawCandidate);

  // 2. Reference validation (§6.1)
  const sanitizeRefs = (refs: string[], fieldDesc: string, required = true): string[] => {
    const clean: string[] = [];
    for (const ref of refs) {
      if (ref.startsWith("evt_")) {
        const baseId = ref.split("..")[0] ?? ref;
        if (!options.validEventIds.has(baseId) && !options.validEventIds.has(ref)) {
          warnings.push(`Removed dangling reference '${ref}' in ${fieldDesc}`);
          parsed.uncertain.push(`Dangling reference removed: ${ref} in ${fieldDesc}`);
          continue;
        }
      }
      if (!summaryRefSchema.safeParse(ref).success) {
        warnings.push(`Removed malformed reference '${ref.slice(0, 40)}' in ${fieldDesc}`);
        continue;
      }
      clean.push(ref);
    }
    // Only fields whose schema needs a ref get the span start as a stand-in;
    // optional ones stay empty rather than inventing provenance.
    if (clean.length === 0 && required) {
      clean.push(options.span.from);
    }
    return clean;
  };

  for (const c of parsed.constraints) {
    c.refs = sanitizeRefs(c.refs, "constraints", false);
  }
  for (const comp of parsed.completed) {
    comp.refs = sanitizeRefs(comp.refs, `completed work '${comp.text}'`);
  }
  for (const dec of parsed.decisions) {
    dec.refs = sanitizeRefs(dec.refs, `decision '${dec.text}'`);
  }
  for (const cmd of parsed.commands) {
    cmd.refs = sanitizeRefs(cmd.refs, `command '${cmd.cmd}'`);
  }
  for (const t of parsed.tests) {
    t.refs = sanitizeRefs(t.refs, `test '${t.what}'`, false);
  }
  for (const pref of parsed.userPreferencesStated) {
    pref.refs = sanitizeRefs(pref.refs, `user preference '${pref.text}'`);
  }
  for (const err of parsed.errorsSeen) {
    err.refs = sanitizeRefs(err.refs, `error '${err.message}'`, false);
  }

  // 3. Cross-check against deterministic Task Ledger (§6.2)
  const ledger = options.ledger;

  // 3.1 Files check:
  // Every path in ledger.filesChanged whose lastEvent falls in the span must appear in filesAndSymbols
  const spanEventIdSet = new Set(options.span.eventIds);
  const summaryFilePaths = new Set(parsed.filesAndSymbols.map((f) => f.path));

  for (const fc of ledger.filesChanged) {
    if (spanEventIdSet.has(fc.lastEvent)) {
      if (!summaryFilePaths.has(fc.path)) {
        parsed.filesAndSymbols.push({
          path: fc.path,
          symbols: fc.symbols ?? [],
          change: "(auto) modified; see refs",
        });
        warnings.push(`Auto-inserted missing file from ledger into summary: ${fc.path}`);
      }
    }
  }

  // 3.2 Commands check:
  for (const cmd of parsed.commands) {
    const match = ledger.commands.find((c) => c.cmd === cmd.cmd || cmd.cmd.includes(c.cmd));
    if (match && match.exitCode !== null) {
      cmd.outcome =
        match.exitCode === 0 ? "exit code 0 (pass)" : `exit code ${match.exitCode} (fail)`;
    }
  }

  // 3.3 Tests check:
  // tests[].status must equal the corresponding ledger check status. Ledger wins on mismatch.
  for (const t of parsed.tests) {
    const match = ledger.checks.find(
      (c) => c.command === t.what || t.what.includes(c.command) || c.kind === t.what,
    );
    if (match && match.status !== t.status) {
      warnings.push(
        `Corrected test status for '${t.what}' from '${t.status}' to ledger status '${match.status}'`,
      );
      t.status = match.status;
    }
  }

  // 3.4 Plan / Completed check:
  // completed items claiming a plan item done require that item to be done in the ledger. Otherwise move to remaining.
  const verifiedCompleted: typeof parsed.completed = [];
  for (const item of parsed.completed) {
    const planMatch = ledger.plan.find(
      (p) =>
        p.title.toLowerCase() === item.text.toLowerCase() ||
        item.text.toLowerCase().includes(p.title.toLowerCase()),
    );
    if (planMatch && planMatch.status !== "done") {
      warnings.push(
        `Demoted plan item '${item.text}' from completed to remaining (ledger status: ${planMatch.status})`,
      );
      if (!parsed.remaining.includes(item.text)) {
        parsed.remaining.push(item.text);
      }
    } else {
      verifiedCompleted.push(item);
    }
  }
  parsed.completed = verifiedCompleted;

  // 4. Contradiction detection (§6.3)
  const existingDecisions = [
    ...(ledger.decisions ?? []),
    ...(options.previousSummaries?.flatMap((s) => s.decisions) ?? []),
  ];

  for (const newDec of parsed.decisions) {
    for (const ex of existingDecisions) {
      // Check for subject keyword overlap with conflicting polarity
      const newLower = newDec.text.toLowerCase();
      const exLower = ex.text.toLowerCase();
      const words = newLower.split(/\s+/).filter((w) => w.length > 3);
      const overlap = words.filter((w) => exLower.includes(w));
      if (overlap.length >= 2) {
        // Keyword overlap: check for negation or conflict markers
        const hasNegation =
          (newLower.includes("never") && !exLower.includes("never")) ||
          (newLower.includes("use") && exLower.includes("do not use")) ||
          (newLower.includes("always") && exLower.includes("optional"));
        if (hasNegation) {
          const warning = `Possible contradiction: '${newDec.text}' vs existing decision '${ex.text}'; which is current?`;
          warnings.push(warning);
          parsed.uncertain.push(warning);
        }
      }
    }
  }

  return { summary: parsed, warnings };
}

/**
 * Builds a deterministic fallback summary directly from the task ledger and event digests
 * without calling any LLM model.
 */
export function buildDeterministicFallbackSummary(options: {
  span: CompactionSpan;
  ledger: TaskLedger;
  events: readonly RylowEvent[] | RylowEvent[];
}): CompactionSummary {
  const ledger = options.ledger;
  const span = options.span;
  const spanRef = span.from;

  const files = ledger.filesChanged.map((fc) => ({
    path: fc.path,
    symbols: fc.symbols ?? [],
    change: fc.ops.join(", "),
  }));

  const commands = ledger.commands.slice(-10).map((cmd) => ({
    cmd: cmd.cmd,
    outcome: cmd.exitCode === 0 ? "exit code 0 (pass)" : `exit code ${cmd.exitCode ?? "unknown"}`,
    refs: validRefs([cmd.event]).length > 0 ? validRefs([cmd.event]) : [spanRef],
  }));

  const tests = ledger.checks.map((chk) => ({
    what: chk.command,
    status: chk.status,
    refs: validRefs([chk.event]),
  }));

  const completed = ledger.plan
    .filter((p) => p.status === "done")
    .map((p) => ({
      text: p.title,
      // Plan evidence is free text: only well-formed refs may be carried over.
      refs: validRefs(p.evidence).length > 0 ? validRefs(p.evidence) : [spanRef],
    }));

  const decisions = ledger.decisions.map((d) => ({
    text: d.text,
    rationale: d.rationale,
    refs: validRefs(d.source).length > 0 ? validRefs(d.source) : [spanRef],
  }));

  const constraints = ledger.constraints.map((c) => ({
    text: c.text,
    refs: [] as string[],
  }));

  return {
    id: generateCompactionId(),
    span: {
      from: span.from,
      to: span.to,
      turns: span.turns,
      tokensBefore: span.tokensBefore,
    },
    objective: ledger.objective || "Perform requested software development tasks",
    constraints,
    completed,
    currentState: `Deterministic summary generated from task ledger across ${span.turns} turns.`,
    decisions,
    filesAndSymbols: files,
    commands,
    tests,
    remaining: ledger.plan.filter((p) => p.status !== "done").map((p) => p.title),
    blockers: ledger.blockers.map((b) => b.text),
    assumptions: ledger.assumptions.map((a) => a.text),
    userPreferencesStated: [],
    errorsSeen: [],
    nextActions: ledger.plan
      .filter((p) => p.status === "pending" || p.status === "in_progress")
      .slice(0, 5)
      .map((p) => p.title),
    uncertain: [
      "Deterministic fallback summary generated without LLM call: decisions, preferences and completed work are listed only when the task ledger recorded them.",
    ],
    trust: "project",
    model: "deterministic",
    createdAt: new Date().toISOString(),
  };
}

/**
 * Merges the two oldest summaries into a single epoch summary.
 * Pinned user preferences and constraints are carried forward verbatim without re-paraphrasing.
 */
export function mergeEpochSummaries(
  oldest: CompactionSummary,
  secondOldest: CompactionSummary,
): CompactionSummary {
  // Combine spans
  const combinedSpan = {
    from: oldest.span.from,
    to: secondOldest.span.to,
    turns: oldest.span.turns + secondOldest.span.turns,
    tokensBefore: oldest.span.tokensBefore + secondOldest.span.tokensBefore,
  };

  // Pinned user preferences carried forward verbatim
  const prefMap = new Map<string, { text: string; refs: string[] }>();
  for (const p of [...oldest.userPreferencesStated, ...secondOldest.userPreferencesStated]) {
    prefMap.set(p.text, p);
  }

  // Constraints carried forward verbatim
  const constraintMap = new Map<string, { text: string; refs: string[] }>();
  for (const c of [...oldest.constraints, ...secondOldest.constraints]) {
    constraintMap.set(c.text, c);
  }

  // Decisions merged and deduplicated
  const decisionMap = new Map<string, { text: string; rationale: string; refs: string[] }>();
  for (const d of [...oldest.decisions, ...secondOldest.decisions]) {
    decisionMap.set(d.text, d);
  }

  // Files & symbols merged and deduplicated
  const fileMap = new Map<string, { path: string; symbols: string[]; change: string }>();
  for (const f of [...oldest.filesAndSymbols, ...secondOldest.filesAndSymbols]) {
    const existing = fileMap.get(f.path);
    if (existing) {
      const syms = Array.from(new Set([...existing.symbols, ...f.symbols]));
      fileMap.set(f.path, {
        path: f.path,
        symbols: syms,
        change: `${existing.change}; ${f.change}`,
      });
    } else {
      fileMap.set(f.path, f);
    }
  }

  // Completed items merged and deduplicated
  const completedMap = new Map<string, { text: string; refs: string[] }>();
  for (const c of [...oldest.completed, ...secondOldest.completed]) {
    completedMap.set(c.text, c);
  }

  // Tests merged: later test status wins
  const testMap = new Map<
    string,
    { what: string; status: "pass" | "fail" | "error" | "not_run"; refs: string[] }
  >();
  for (const t of [...oldest.tests, ...secondOldest.tests]) {
    testMap.set(t.what, t);
  }

  return {
    id: generateCompactionId(),
    span: combinedSpan,
    objective: secondOldest.objective || oldest.objective,
    constraints: Array.from(constraintMap.values()),
    completed: Array.from(completedMap.values()),
    currentState:
      `Epoch summary merged across ${combinedSpan.turns} turns. ${secondOldest.currentState}`.slice(
        0,
        3000,
      ),
    decisions: Array.from(decisionMap.values()),
    filesAndSymbols: Array.from(fileMap.values()),
    commands: [...oldest.commands.slice(-5), ...secondOldest.commands.slice(-5)],
    tests: Array.from(testMap.values()),
    remaining: Array.from(new Set([...oldest.remaining, ...secondOldest.remaining])),
    blockers: Array.from(new Set([...oldest.blockers, ...secondOldest.blockers])),
    assumptions: Array.from(new Set([...oldest.assumptions, ...secondOldest.assumptions])),
    userPreferencesStated: Array.from(prefMap.values()),
    errorsSeen: [...oldest.errorsSeen, ...secondOldest.errorsSeen],
    nextActions:
      secondOldest.nextActions.length > 0 ? secondOldest.nextActions : oldest.nextActions,
    uncertain: Array.from(new Set([...oldest.uncertain, ...secondOldest.uncertain])),
    trust:
      oldest.trust === "untrusted" || secondOldest.trust === "untrusted" ? "untrusted" : "project",
    model: `epoch-merge(${oldest.model},${secondOldest.model})`,
    createdAt: new Date().toISOString(),
  };
}

/**
 * Executes Tier 1 Compaction (T1):
 * 1. Selects candidate uncompacted turn span.
 * 2. Prompts summarizer for structured summary.
 * 3. Validates against schema with 1 retry on error.
 * 4. Falls back to deterministic summary on double failure.
 * 5. Cross-checks against TaskLedger (deterministic truth).
 * 6. Merges into epoch summary if summaries reach maxSummaries (default 4).
 */
export async function executeCompactionT1(
  options: ExecuteCompactionT1Options,
): Promise<CompactionT1Result | null> {
  const previousSummaries = options.previousSummaries ? [...options.previousSummaries] : [];
  const lastCompactedEventId = previousSummaries[previousSummaries.length - 1]?.span.to;

  const span = selectT1Span(options.events, {
    recentTurns: options.config?.recentTurns ?? 3,
    lastCompactedEventId,
  });

  if (!span) {
    return null;
  }

  // Valid event IDs set for reference validation
  const validEventIds = new Set<string>();
  for (const evt of options.events) {
    validEventIds.add(evt.id);
  }
  for (const sum of previousSummaries) {
    validEventIds.add(sum.span.from);
    validEventIds.add(sum.span.to);
  }

  let summary: CompactionSummary | null = null;
  const allWarnings: string[] = [];
  let retried = false;
  let fallbackUsed = false;

  // Attempt 1: Call summarizer
  const prompt1 = buildSummarizerPrompt({
    span,
    ledger: options.ledger,
    focus: options.config?.focus,
    previousSummaries,
  });

  try {
    const rawResponse = await callSummarizer(options.summarizer, {
      prompt: prompt1,
      span,
      ledger: options.ledger,
      events: options.events,
      focus: options.config?.focus,
      previousSummaries,
      signal: options.signal,
    });

    const parsedJson = JSON.parse(rawResponse);
    const validated = validateAndCrossCheckSummary(parsedJson, {
      span,
      ledger: options.ledger,
      validEventIds,
      previousSummaries,
    });
    summary = validated.summary;
    allWarnings.push(...validated.warnings);
  } catch (err: unknown) {
    // A failing model call is not a bad summary: fail loudly, keep the history.
    if (err instanceof SummarizerTransportError) throw err;
    retried = true;
    const errorMsg = err instanceof Error ? err.message : String(err);

    // Attempt 2: Retry with validation error feedback
    const prompt2 = buildSummarizerPrompt({
      span,
      ledger: options.ledger,
      focus: options.config?.focus,
      previousSummaries,
      validationError: errorMsg,
    });

    try {
      const rawResponse2 = await callSummarizer(options.summarizer, {
        prompt: prompt2,
        span,
        ledger: options.ledger,
        events: options.events,
        focus: options.config?.focus,
        previousSummaries,
        validationError: errorMsg,
        signal: options.signal,
      });

      const parsedJson2 = JSON.parse(rawResponse2);
      const validated2 = validateAndCrossCheckSummary(parsedJson2, {
        span,
        ledger: options.ledger,
        validEventIds,
        previousSummaries,
      });
      summary = validated2.summary;
      allWarnings.push(...validated2.warnings);
    } catch (err2: unknown) {
      if (err2 instanceof SummarizerTransportError) throw err2;
      // Both attempts failed: resort to deterministic fallback
      fallbackUsed = true;
      summary = compactionSummarySchema.parse(
        buildDeterministicFallbackSummary({
          span,
          ledger: options.ledger,
          events: options.events,
        }),
      );
      allWarnings.push("LLM summarization failed twice; deterministic fallback summary generated.");
    }
  }

  if (!summary) {
    fallbackUsed = true;
    summary = buildDeterministicFallbackSummary({
      span,
      ledger: options.ledger,
      events: options.events,
    });
  }

  // Manage summary list & apply epoch merge if >= maxSummaries (default 4)
  const maxSummaries = options.config?.maxSummaries ?? 4;
  previousSummaries.push(summary);

  if (previousSummaries.length >= maxSummaries) {
    // Merge the 2 oldest summaries into an epoch summary
    const oldest = previousSummaries[0];
    const secondOldest = previousSummaries[1];
    if (oldest && secondOldest) {
      const mergedEpoch = mergeEpochSummaries(oldest, secondOldest);
      // A merge the schema rejects would make the context.compacted event
      // unloadable on resume: keep the two summaries instead.
      if (compactionSummarySchema.safeParse(mergedEpoch).success) {
        previousSummaries.splice(0, 2, mergedEpoch);
      } else {
        allWarnings.push("Epoch merge skipped: the merged summary did not fit the schema.");
      }
    }
  }

  const renderedMarkdown = renderSummaryMarkdown(summary);
  const summaryTokens = estimateTokens(renderedMarkdown);
  const tokensSaved = Math.max(0, span.tokensBefore - summaryTokens);

  return {
    summary,
    allSummaries: previousSummaries,
    renderedMarkdown,
    span,
    warnings: allWarnings,
    retried,
    fallbackUsed,
    tokensSaved,
  };
}
