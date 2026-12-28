import * as crypto from "node:crypto";
import {
  attachRequestPerf,
  buildRetryStatus,
  classifyProviderError,
  convertHistory,
  defaultRegistry,
  type Effort,
  type ModelInfo,
  type NormalizedRequest,
  streamWithRetryAndFallback,
  synthesizeModelInfo,
  UNKNOWN_CONTEXT_WINDOW,
  UNKNOWN_MAX_OUTPUT,
  validateEffortLevel,
} from "@rylow/ai";
import {
  type ApprovalMode,
  type CanonicalMessage,
  type ModelInfo as CatalogModelInfo,
  type ContentBlock,
  createRylowError,
  ErrorCode,
  generateEventId,
  type RiskLevel,
  type RylowError,
  type RylowEvent,
  type ToolCallBlock,
} from "@rylow/protocol";
import { buildContextPacket } from "../context/budgeter.js";
import { estimateMessagesTokens, estimateTokens, updateCalibration } from "../context/estimator.js";
import { computeFilesVersion, isCheckStale } from "../context/ledger.js";
import { compactSession, DEFAULT_T1_SHARE, effectiveWindow, T0_SHARE } from "../context/manager.js";
import {
  attachVolatileTail,
  buildRequestContext,
  buildVolatileText,
  cacheStats,
  compactionThresholds,
  maskStateFor,
  recentTurnsForTail,
  repoMapTokenBudget,
  restoreMaskState,
  sessionFilePaths,
} from "../context/request-context.js";
import { createModelSummarizer } from "../context/summarizer.js";
import { currentGitBranch, localDateString } from "../context/system-prompt.js";
import { PolicyEngine } from "../policy/engine.js";
import { SessionStore } from "../session/store.js";
import { coerceToolArgs } from "../tools/coerce.js";
import {
  type ExecutedToolResult,
  type ScheduledToolCall,
  ToolExecutor,
} from "../tools/executor.js";
import { canFastPathReply, classifyPromptIntent } from "./conversational.js";
import { DoomLoopGuard, loopSuggestion, normalizeChant, readCheckOutcome } from "./guards.js";
import { compactSystemPrompt, resolveProfile } from "./profile.js";
import { describeTextTools, parseTextToolCalls, textifyMessages } from "./text-tools.js";
import { resolveToolName } from "./tool-names.js";
import type { RunInput, RunnerDeps, RunOutcome } from "./types.js";

/** Model turns per run unless settings.budget.maxTurns says otherwise. */
const DEFAULT_MAX_TURNS = 200;
/** Continuations allowed per answer when the model hits its output limit. */
const MAX_CONTINUATIONS = 2;
const CONTINUE_PROMPT = "Continue exactly where you stopped. Do not repeat what you already wrote.";
const TOOL_ARGS_TRUNCATED_MESSAGE =
  "TOOL_ARGS_TRUNCATED: your output hit the token limit; split the content into smaller edits.";
/** Policy denials in a row (no successful tool call between) before the run stops. */
const MAX_CONSECUTIVE_DENIALS = 3;
const PLAN_MODE_HINT = "You are in plan mode: produce a plan instead of editing.";
/** Checks run after a run that edited files, unless settings choose others. */
const DEFAULT_VERIFY_KINDS = ["typecheck", "test"];

interface CheckFailure {
  file?: string | undefined;
  line?: number | undefined;
  message: string;
}

/** The parts of run_check output the loop reads. */
interface CheckData {
  status: string;
  failures?: CheckFailure[] | undefined;
}

interface FailingCheck {
  kind: string;
  failures?: CheckFailure[] | undefined;
  message: string;
}

/** One short reason why tool-call text is not JSON. */
function describeBadJson(raw: string): string {
  if (!raw.trim()) return "the arguments were empty";
  try {
    JSON.parse(raw);
    return "the arguments were not a JSON object";
  } catch (err) {
    return (err instanceof Error ? err.message : String(err)).slice(0, 100);
  }
}

/**
 * Short digest of a tool result, so the guard tells "same call, same answer" from progress.
 * Timings ("exit 0 | 387ms") are left out: the same command with the same output is the same
 * answer however long it took, and a timing that differs every run hid every repeat.
 */
function resultKey(result: { content: string }): string {
  const stable = result.content.replace(/\b\d+(?:\.\d+)?\s?(?:ms|s)\b/g, "#");
  return crypto.createHash("sha1").update(stable).digest("hex").slice(0, 12);
}

/**
 * Risk of one call. riskOf sees the model's raw arguments, so it can throw on a
 * missing field; the tool's own validation then reports the problem. A throwing
 * riskOf falls back to the static risk, or to the strictest-but-one level.
 */
function safeRisk(
  reg: { contract: { riskOf?: unknown; risk?: RiskLevel } } | undefined,
  args: unknown,
  workspaceRoot: string,
): RiskLevel {
  const contract = reg?.contract as
    | {
        riskOf?: (a: unknown, ctx: { workspaceRoot: string }) => RiskLevel | undefined;
        risk?: RiskLevel;
      }
    | undefined;
  try {
    return contract?.riskOf?.(args, { workspaceRoot }) ?? contract?.risk ?? "R1";
  } catch {
    return contract?.risk ?? "R2";
  }
}

const LOOP_STOP_MESSAGE =
  "Stopped: Rylow was repeating itself. Say what to do differently, or give a hint, and run it again.";
/** Turns with no edit and nothing new learned before the loop is called stuck. */
const NO_PROGRESS_TURNS = 10;
/** Invalid or unknown tool calls in a row before the loop is called stuck. */
const MAX_MISTAKES = 5;

const DEFAULT_SYSTEM_PROMPT = "You are Rylow, an expert autonomous terminal AI coding agent.";
/** Turns to wait before retrying a compaction that failed. */
const COMPACTION_RETRY_TURNS = 3;

const EDIT_DECISION_REASON =
  "User chose to edit this action instead. Ask the user what they want changed.";

/**
 * Resolves like `promise`, but rejects with CANCELLED as soon as `signal`
 * aborts (an approval prompt must not keep a cancelled run alive).
 */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  const cancelled = () =>
    createRylowError({ code: ErrorCode.CANCELLED, class: "agent", userMessage: "Cancelled." });
  if (signal.aborted) return Promise.reject(cancelled());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(cancelled());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/** The tool result the model sees for a call the policy engine denied. */
function policyDenialMessage(
  tool: string,
  mode: ApprovalMode,
  decision: { code?: string | undefined; reason: string },
): string {
  const hint = mode === "plan" ? PLAN_MODE_HINT : `${decision.reason}.`;
  return `${decision.code ?? "POLICY_DENIED"}: "${tool}" is not allowed in ${mode} mode. ${hint}`;
}

const EFFECT_RANK = { allow: 0, ask: 1, deny: 2 } as const;

/** The inner calls of a `batch` tool call (empty for any other tool). */
function batchSubCalls(call: { name: string; args: unknown }): Array<{
  tool: string;
  input: unknown;
}> {
  if (call.name !== "batch") return [];
  const calls = (call.args as { calls?: unknown } | null)?.calls;
  if (!Array.isArray(calls)) return [];
  return calls.flatMap((c) =>
    c && typeof c === "object" && typeof (c as { tool?: unknown }).tool === "string"
      ? [{ tool: (c as { tool: string }).tool, input: (c as { input?: unknown }).input ?? {} }]
      : [],
  );
}

/**
 * Conservative ModelInfo for a model the caller gave no metadata for. The
 * provider comes from the "provider/model-id" prefix and the protocol family
 * from the provider registry (OpenAI-compatible chat for unregistered
 * providers). A bare id names no provider: that is MODEL_UNRESOLVED, never a
 * silent "openai" guess.
 */
function fallbackModelInfo(ref: string): ModelInfo {
  const synthesized = synthesizeModelInfo(ref, defaultRegistry);
  if (synthesized) return synthesized;
  const slash = ref.indexOf("/");
  if (slash <= 0) {
    throw createRylowError({
      code: ErrorCode.MODEL_UNRESOLVED,
      class: "config",
      userMessage: ref
        ? `Cannot determine the provider of model '${ref}'. Use provider/model-id (e.g. ollama/${ref}).`
        : "No model selected. Pass a model as provider/model-id.",
    });
  }
  return {
    id: ref,
    ref,
    name: ref,
    provider: ref.slice(0, slash).toLowerCase(),
    family: "openai-chat",
    contextWindow: UNKNOWN_CONTEXT_WINDOW,
    maxOutput: UNKNOWN_MAX_OUTPUT,
    caps: { tools: true, parallelTools: true, reasoning: false },
  };
}

/**
 * Runs the single-agent turn loop according to CANONICAL_SPEC §8 and AGENT_LOOP.md.
 */
export async function runAgent(input: RunInput, deps: RunnerDeps): Promise<RunOutcome> {
  // The timer ends on every exit path (done, error, cancelled, thrown).
  const stopTurn = input.perf?.startTimer("turn_total");
  try {
    return await runAgentTurns(input, deps);
  } finally {
    stopTurn?.();
  }
}

async function runAgentTurns(input: RunInput, deps: RunnerDeps): Promise<RunOutcome> {
  const perf = input.perf;
  perf?.mark("agent_enter");

  const session =
    input.session ??
    (await SessionStore.create({
      projectRoot: input.projectRoot,
      model: input.model ?? "default",
      mode: input.mode ?? "ask",
    }));

  const sessionId = session.getState().meta.id;
  const maxTurns = input.maxTurns ?? DEFAULT_MAX_TURNS;
  const maxCostUsd = input.maxCostUsd ?? null;

  // Resolve the model once per run, before anything is recorded.
  const requestedModel = input.model || session.getState().model.main || "";
  const modelInfo: ModelInfo = input.modelInfo ?? fallbackModelInfo(requestedModel);
  perf?.setMeta("provider", modelInfo.provider);
  perf?.setMeta("model", modelInfo.id);
  const maxOutputTokens = input.maxOutputTokens ?? Math.min(modelInfo.maxOutput ?? 16384, 64000);
  const effortCheck = input.effort
    ? validateEffortLevel(modelInfo as unknown as CatalogModelInfo, input.effort)
    : undefined;
  const effort =
    input.effort && effortCheck?.valid ? (input.effort.toLowerCase() as Effort) : undefined;
  const executor = new ToolExecutor(deps.toolRegistry, {
    sessionIndex: deps.sessionIndex,
    orchestrator: deps.orchestrator,
    maxConcurrency: input.toolConcurrency,
    maxOutputBytes: input.toolOutputMaxBytes,
  });
  const policyEngine = deps.policyEngine ?? new PolicyEngine();
  const guard = new DoomLoopGuard();
  const collectedEvents: RylowEvent[] = [];

  // Tool calls of the latest assistant message that have no result yet.
  // Every exit path closes them so the history never has a dangling call.
  const openCalls = new Map<string, string>();

  const emit = async (event: RylowEvent, persist = true) => {
    // Streaming deltas are not kept: the outcome lists what the session stored.
    if (persist) collectedEvents.push(event);
    if (
      event.type === "tool.completed" ||
      event.type === "tool.failed" ||
      event.type === "tool.cancelled"
    ) {
      openCalls.delete(event.data.callId);
    }
    if (persist) {
      await session.append(event);
    }
    try {
      input.onEvent?.(event);
    } catch {
      // A failing display sink must not abort the run or a parallel tool group.
    }
  };

  const emitEvent = <T extends RylowEvent["type"]>(
    type: T,
    data: Extract<RylowEvent, { type: T }>["data"],
  ): Promise<void> =>
    emit({
      v: 1,
      id: generateEventId(),
      ts: new Date().toISOString(),
      session: sessionId,
      agent: "main",
      type,
      data,
    } as RylowEvent);

  /** Gives every still-open tool call a result (cancelled, or failed with `code`). */
  const closeOpenCalls = async (how: { cancelled: true } | { code: string; error: string }) => {
    for (const [callId, name] of [...openCalls]) {
      if ("cancelled" in how) {
        await emitEvent("tool.cancelled", { callId, name, partialOutput: "Tool call cancelled." });
      } else {
        await emitEvent("tool.failed", { callId, name, error: how.error, code: how.code });
      }
    }
  };

  /** Ends the run as cancelled: open calls get results, the turn is closed. */
  const cancelRun = async (): Promise<RunOutcome> => {
    await closeOpenCalls({ cancelled: true });
    await emitEvent("turn.completed", { turnId: `turn_${turn}`, status: "cancelled" });
    await session.fsync();
    return { status: "cancelled", exitCode: 130, turns: turn, events: collectedEvents };
  };

  // P0 / P1: Emit initial user message
  const stopUserPersist = perf?.startTimer("user_persist");
  const userEvent: RylowEvent = {
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session: sessionId,
    agent: "main",
    type: "user.message",
    data: { text: input.prompt },
  };
  await emit(userEvent);
  stopUserPersist?.();

  let turn = 1;
  let fixAttempts = 0;
  let consecutiveDenials = 0;
  // Calls the model got wrong in a row (bad JSON, unknown tool, invalid input).
  let mistakes = 0;
  // Doom-loop ladder: 1 notice, 2 synthetic result, 3 ask the user, 4 stop.
  let loopStrikes = 0;
  const runStartedAt = Date.now();
  let runTokens = 0;
  let limitHit: "turns" | "time" | "tokens" = "turns";
  const recentAssistantTexts: string[] = [];
  const seenResults = new Set<string>();
  let turnsWithoutProgress = 0;
  let finalAnswer: string | undefined;
  // The model's last words in this run: some models (Gemini) write the summary next to their
  // last tool call and then end with an empty message.
  let lastText = "";
  // Text of answers cut off by the output limit, awaiting their continuation.
  let partialAnswer = "";
  let continuations = 0;
  // Provider-reported cost of this run so far (settings.budget.maxCostUsd).
  let runCostUsd = 0;
  /** Subagent spend; a failing hook counts as none. */
  const extra = () => {
    try {
      return input.extraSpend?.() ?? { tokens: 0, costUsd: 0 };
    } catch {
      return { tokens: 0, costUsd: 0 };
    }
  };
  const totalCost = () => runCostUsd + extra().costUsd;

  // Classify conversational intent before building repo map or calling the provider.
  const intentResult = classifyPromptIntent(input.prompt);
  const fastPathEnabled = input.greetingFastPath === true;
  // The message before this prompt: a bare "hi" after a question from the model is an answer.
  const priorMessages = session.getState().messages;
  const previousMessage = priorMessages[priorMessages.length - 2];
  const previousAssistantText =
    previousMessage === undefined
      ? undefined
      : previousMessage.role !== "assistant" ||
          previousMessage.content.some((c) => c.type === "tool_call")
        ? null
        : previousMessage.content.map((c) => (c.type === "text" ? c.text : "")).join("");
  if (
    fastPathEnabled &&
    intentResult.intent === "greeting" &&
    intentResult.reply &&
    canFastPathReply(previousAssistantText)
  ) {
    perf?.setMeta("fastPath", "greeting");
    perf?.setMeta("repoMapSkipped", true);
    const reply = intentResult.reply;
    await emitEvent("turn.started", { turnId: "turn_1" });
    await emit(
      {
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "assistant.delta",
        data: { textDelta: reply },
      },
      false,
    );
    perf?.mark("first_text_delta");
    await emitEvent("assistant.message", { content: [{ type: "text", text: reply }] });
    await emitEvent("agent.completed", { agentId: "main", status: "success", summary: reply });
    await emitEvent("turn.completed", { turnId: "turn_1", status: "success" });
    await session.fsync();
    return { status: "done", exitCode: 0, finalAnswer: reply, turns: 1, events: collectedEvents };
  }

  if (input.effort && !effort) {
    const why = effortCheck?.error;
    await emitEvent("error.raised", {
      severity: "warning",
      error: {
        code: ErrorCode.PROVIDER_REQUEST_PARAM,
        class: "provider",
        retryable: false,
        audience: "user",
        userMessage: `Effort "${input.effort}" was not applied. ${why ?? "The model does not support it."}`,
      },
    });
  }

  // ---- Context management (P10-T03) ----
  const profile = resolveProfile(modelInfo, input.profile);
  const baseSystem = input.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
  /** Tools the model is shown: everything, or the small-model subset. */
  const visibleSpecs = () => {
    const all = deps.toolRegistry.toToolSpecs();
    const allow = profile.toolAllowlist;
    return allow ? all.filter((t) => allow.has(t.name)) : all;
  };
  const systemText =
    (profile.compactPrompt ? compactSystemPrompt(baseSystem) : baseSystem) +
    (profile.textTools ? `\n${describeTextTools(visibleSpecs())}\n` : "");
  if (perf?.enabled) perf.setMeta("profile", profile.size);
  const ctxSettings = deps.contextSettings;
  const effective = effectiveWindow(modelInfo, maxOutputTokens, ctxSettings);
  const t1Share = ctxSettings?.compactAt ?? DEFAULT_T1_SHARE;
  const t0Share = Math.min(T0_SHARE, t1Share - 0.1);
  const summarizer =
    deps.summarizer ??
    createModelSummarizer(deps.modelClient, modelInfo, { sessionId, signal: input.signal });
  // Provider-reported tokens / our raw estimate, refined from usage reports.
  let calibration = 1;
  let lastRawEstimate = 0;
  let compactionRetryAt = 0;
  let overflowRecoveries = 0;
  let forceCompaction = false;
  let repoMapText: string | undefined;
  const shouldBuildRepoMap = !fastPathEnabled || intentResult.intent === "coding";
  if (shouldBuildRepoMap && deps.repoMap) {
    const stopRepoMap = perf?.startTimer("repo_map");
    repoMapText = await deps.repoMap({
      workingSet: sessionFilePaths(session.getState().messages, session.getState().ledger),
      query: input.prompt,
      maxTokens: repoMapTokenBudget(effective, false),
    });
    stopRepoMap?.();
    perf?.setMeta("repoMapSkipped", false);
  } else {
    perf?.setMeta("repoMapSkipped", true);
  }
  const repoMapHeading = "## Repository map (top symbols by importance; may be slightly stale)";
  let repoMapBlock = repoMapText ? `${repoMapHeading}\n${repoMapText}` : "";
  const repoMapActive = Boolean(repoMapText);
  /** Re-ranks the map for this turn: files touched so far are the seeds (cheap, indexed already). */
  const refreshRepoMap = async () => {
    if (!repoMapActive || !deps.repoMap) return;
    const files = sessionFilePaths(session.getState().messages, session.getState().ledger);
    const text = await deps.repoMap({
      workingSet: files,
      query: input.prompt,
      maxTokens: repoMapTokenBudget(effective, files.length > 0),
    });
    if (text) repoMapBlock = `${repoMapHeading}\n${text}`;
  };
  // UX3-B2: everything that changes between turns (date, branch, ledger, repo map) goes in
  // one volatile block appended after the cached prefix (see context/request-context.ts).
  const gitBranch = await currentGitBranch(input.projectRoot);
  const runDate = localDateString();
  const maskState = maskStateFor(session);
  restoreMaskState(session.getEvents(), maskState);
  /** Forgets masks of results that left the history (compacted away), so the map cannot grow forever. */
  const pruneMasks = () =>
    maskState.retainOnly(
      new Set(
        session
          .getState()
          .messages.flatMap((m) =>
            m.content.flatMap((b) => (b.type === "tool_result" ? [b.toolCallId] : [])),
          ),
      ),
    );
  pruneMasks();
  const volatileInput = () => ({
    ledger: session.getState().ledger,
    repoMapBlock,
    date: runDate,
    gitBranch,
  });
  const dynamicBlock = () => buildVolatileText(volatileInput());
  // Cache accounting: the previous request's input size, and whether this request is an
  // expected rebuild (new masks or a compaction moved the prefix).
  let lastInputTotal = 0;
  let rebuildExpected = false;

  /** Records a problem the run recovers from (shown to the user, not the model). */
  const emitWarning = (message: string) =>
    emitEvent("error.raised", {
      severity: "warning",
      error: {
        code: "VERIFY_SKIPPED",
        class: "tool",
        retryable: false,
        audience: "user",
        userMessage: message,
      },
    });

  // Files this run changed are those whose ledger entry is new or has a newer
  // event than at run start (re-editing an already-listed file counts too).
  const filesAtStart = new Map(
    session.getState().ledger.filesChanged.map((f) => [f.path, f.lastEvent] as const),
  );
  const runChangedFiles = () =>
    session.getState().ledger.filesChanged.some((f) => filesAtStart.get(f.path) !== f.lastEvent);

  /** Rung 3: ask the user whether to keep going. No one to ask (headless, SDK) means no. */
  const askToContinue = async (reason: string): Promise<boolean> => {
    if (!input.canAskUser || !input.onApprovalRequest) return false;
    try {
      const answer = await untilAborted(
        input.onApprovalRequest({
          callId: generateEventId(),
          name: "continue_loop",
          args: { reason: `Rylow looks stuck: ${reason}. Keep going?` },
          risk: "R1",
        }),
        input.signal,
      );
      return answer.decision.startsWith("approve");
    } catch {
      return false;
    }
  };

  /**
   * Turn-level loop signals (same text again, many turns without progress, many bad calls).
   * Climbs the same ladder; "stop" ends the run.
   */
  const climbLoopLadder = async (what: string, advice: string): Promise<"continue" | "stop"> => {
    loopStrikes += 1;
    if (loopStrikes <= 2) {
      await emitEvent("user.message", {
        text: `${loopStrikes === 1 ? "Notice" : "STOP"}: ${what}. Try ${advice}.`,
        origin: "loop",
      });
      return "continue";
    }
    if (loopStrikes === 3 && (await askToContinue(what))) {
      loopStrikes = 0;
      guard.reset();
      return "continue";
    }
    return "stop";
  };

  /**
   * Runs one batch of tool calls: propose -> policy -> approval -> checkpoint
   * -> execute. A `verification` batch holds checks the loop itself runs: it is
   * skipped silently when policy refuses it, creates no checkpoint, and never
   * feeds the doom-loop guard or the denial count.
   */
  const runToolBatch = async (
    rawCalls: Array<{ id: string; name: string; args: unknown }>,
    verification: boolean,
    /** Calls that must not run (bad JSON, extra parallel call): callId -> result sent to the model. */
    rejected: ReadonlyMap<string, { code: string; error: string }> = new Map(),
  ): Promise<{
    results: ExecutedToolResult[];
    stoppedForDenials: boolean;
    blockedByGuard: boolean;
    progress: boolean;
  }> => {
    const scheduledCalls: ScheduledToolCall[] = [];
    let stoppedForDenials = false;

    // Results enter the history in call order, whatever order they finish in
    // (Gemini pairs responses to calls by position).
    const order: string[] = [];
    const ready = new Map<string, () => Promise<void>>();
    let released = 0;
    const settle = async (callId: string, emitResult: () => Promise<void>) => {
      ready.set(callId, emitResult);
      while (released < order.length) {
        const next = ready.get(order[released] as string);
        if (!next) break;
        ready.delete(order[released] as string);
        released += 1;
        await next();
      }
    };
    /** Emits every result that is already known, in call order (used when the batch ends early). */
    const settleRest = async () => {
      for (; released < order.length; released += 1) {
        const next = ready.get(order[released] as string);
        if (next) {
          ready.delete(order[released] as string);
          await next();
        }
      }
    };

    // Wrong tool names are mapped and stringly typed arguments repaired BEFORE policy
    // runs, so policy, approval and execution all see exactly the same arguments.
    const calls = rawCalls.map((c) => {
      const name = resolveToolName((n) => deps.toolRegistry.has(n), c.name);
      const schema = deps.toolRegistry.get(name)?.contract.inputSchema;
      return { ...c, name, args: schema ? coerceToolArgs(schema, c.args) : c.args };
    });

    // Arguments the tool's schema rejects are refused before policy and approval, so the
    // user is never asked to approve a call that can only fail. The executor still
    // validates again (and applies schema defaults) before running anything.
    const schemaRefusal = (call: { name: string; args: unknown }) => {
      const parsed = deps.toolRegistry.get(call.name)?.contract.inputSchema.safeParse(call.args);
      if (!parsed || parsed.success) return undefined;
      const issues = parsed.error.issues
        .map((iss) => `${iss.path.join(".") || "root"}: ${iss.message}`)
        .join("; ");
      return { code: "TOOL_INVALID_INPUT", error: `Invalid input for ${call.name}: ${issues}` };
    };

    for (const call of calls) {
      const refusal = rejected.get(call.id) ?? schemaRefusal(call);
      if (refusal !== undefined) {
        order.push(call.id);
        if (refusal.code === "TOOL_ARGS_INVALID" || refusal.code === "TOOL_INVALID_INPUT")
          mistakes += 1;
        await settle(call.id, () =>
          emitEvent("tool.failed", {
            callId: call.id,
            name: call.name,
            error: refusal.error,
            code: refusal.code,
          }),
        );
        continue;
      }
      const reg = deps.toolRegistry.get(call.name);
      const risk: RiskLevel = safeRisk(reg, call.args, input.projectRoot);
      const concurrencySafe = reg?.contract.concurrencySafe ?? false;

      // Mode and rules are read per call so a /mode change or an
      // "approve for session" answer applies to the very next call.
      const effectiveMode = input.getMode?.() ?? input.mode ?? session.getState().mode ?? "ask";
      const rules = [...(input.rules ?? []), ...(input.getRules?.() ?? [])];
      const evaluate = (tool: string, args: unknown, callRisk: RiskLevel) =>
        policyEngine.evaluate({
          tool,
          args,
          risk: callRisk,
          mode: effectiveMode,
          workspace: {
            root: input.projectRoot,
            trusted: input.isTrusted ?? true,
          },
          sandbox: input.sandbox,
          allowYolo: input.allowYolo,
          rules,
        });
      let policyDecision = evaluate(call.name, call.args, risk);
      // batch must not bypass policy: every sub-call is evaluated as if called directly,
      // and the strictest decision (deny > ask > allow) applies to the whole batch.
      for (const sub of batchSubCalls(call)) {
        const subReg = deps.toolRegistry.get(sub.tool);
        const subRisk = safeRisk(subReg, sub.input, input.projectRoot);
        // batch itself refuses anything above R0, so don't prompt for those calls.
        if (subRisk !== "R0") continue;
        const subDecision = evaluate(sub.tool, sub.input, subRisk);
        if (EFFECT_RANK[subDecision.effect] > EFFECT_RANK[policyDecision.effect]) {
          policyDecision = subDecision;
        }
      }

      // Opt-in preToolUse hook (user settings only): exit code 2 blocks the call.
      if (input.toolHooks && policyDecision.effect !== "deny") {
        const hook = await input.toolHooks.preToolUse({
          tool: call.name,
          args: call.args,
          risk,
          sessionId,
        });
        if (hook?.blocked) {
          policyDecision = { effect: "deny", risk, reason: hook.message, code: "HOOK_BLOCKED" };
        }
      }

      const noApprover = policyDecision.effect === "ask" && !input.onApprovalRequest;
      if (verification && (policyDecision.effect === "deny" || noApprover)) continue;

      // P5: Emit tool.proposed
      await emitEvent("tool.proposed", {
        callId: call.id,
        name: call.name,
        args: (call.args as Record<string, unknown>) ?? {},
        risk,
      });
      order.push(call.id);

      if (policyDecision.effect === "deny") {
        // Tell the model why and let it adapt; only repeated denials stop the run.
        consecutiveDenials += 1;
        const denial = policyDenialMessage(call.name, effectiveMode, policyDecision);
        await settle(call.id, () =>
          emitEvent("tool.failed", {
            callId: call.id,
            name: call.name,
            error: denial,
            code: policyDecision.code ?? "POLICY_DENIED",
          }),
        );
        if (consecutiveDenials >= MAX_CONSECUTIVE_DENIALS) {
          stoppedForDenials = true;
          break;
        }
        continue;
      }

      if (policyDecision.effect === "ask") {
        // Fail closed: with nobody to ask (subagents, SDK callers), never run it.
        if (!input.onApprovalRequest) {
          consecutiveDenials += 1;
          await settle(call.id, () =>
            emitEvent("tool.failed", {
              callId: call.id,
              name: call.name,
              error: `NEEDS_APPROVAL: "${call.name}" needs approval in ${effectiveMode} mode, but there is no approval handler; run in a mode that allows this action.`,
              code: "NEEDS_APPROVAL",
            }),
          );
          if (consecutiveDenials >= MAX_CONSECUTIVE_DENIALS) {
            stoppedForDenials = true;
            break;
          }
          continue;
        }

        await emitEvent("tool.approval.requested", {
          callId: call.id,
          name: call.name,
          args: (call.args as Record<string, unknown>) ?? {},
          risk,
          promptOptions: ["approve_once", "approve_session", "approve_always", "deny"],
        });

        const decision = await untilAborted(
          input.onApprovalRequest({
            callId: call.id,
            name: call.name,
            args: (call.args as Record<string, unknown>) ?? {},
            risk,
            ...(verification ? { verification: true } : {}),
          }),
          input.signal,
        );

        await emitEvent("tool.approval.resolved", {
          callId: call.id,
          decision: decision.decision,
          reason: decision.reason,
        });

        // Only explicit approvals run the call; "edit" has no edit flow yet,
        // so it must never fall through to executing the original call.
        if (!decision.decision.startsWith("approve")) {
          const reason =
            decision.decision === "edit"
              ? EDIT_DECISION_REASON
              : (decision.reason ?? "Denied by user");
          await settle(call.id, () =>
            emitEvent("tool.failed", {
              callId: call.id,
              name: call.name,
              error: `POLICY_DENIED: ${reason}`,
              code: "POLICY_DENIED",
            }),
          );
          continue;
        }
      }

      scheduledCalls.push({
        callId: call.id,
        name: call.name,
        args: call.args,
        risk,
        concurrencySafe,
      });
    }

    if (stoppedForDenials) {
      await settleRest();
      return { results: [], stoppedForDenials, blockedByGuard: false, progress: false };
    }

    // Checkpoint before executing mutating (R1+) tool calls
    const hasMutatingCalls = scheduledCalls.some((c) => c.risk !== "R0");
    if (!verification && hasMutatingCalls && deps.checkpointManager) {
      try {
        const cp = await deps.checkpointManager.createCheckpoint({
          reason: "pre-write",
          description: `Pre-write snapshot before turn ${turn}`,
        });
        await emitEvent("checkpoint.created", {
          checkpointId: cp.id,
          gitCommitSha: cp.gitCommitSha,
          description: cp.description,
        });
      } catch (err) {
        // The edit still runs, but the user must know /undo cannot revert it.
        await emitEvent("error.raised", {
          severity: "warning",
          error: {
            code: ErrorCode.CHECKPOINT_FAILED,
            class: "store",
            retryable: false,
            audience: "user",
            userMessage: `Checkpoint failed — /undo will not cover this change: ${err instanceof Error ? err.message : String(err)}`,
          },
        });
      }
    }

    let blockedByGuard = false;
    let progress = false;
    // Doom-loop notices wait until every result of this batch is recorded:
    // a user message between tool results breaks the provider's pairing rules.
    const notices: string[] = [];

    // P6: Execute tools with scheduling
    const results = await executor.executeAll(
      scheduledCalls,
      session,
      input.projectRoot,
      input.signal ?? new AbortController().signal,
      async (startCall) => {
        await emitEvent("tool.started", {
          callId: startCall.callId,
          name: startCall.name,
          args: (startCall.args as Record<string, unknown>) ?? {},
        });
      },
      async (result) => {
        if (!verification) {
          if (result.code === "TOOL_UNKNOWN" || result.code === "TOOL_INVALID_INPUT") mistakes += 1;
          else if (result.ok) mistakes = 0;
          if (result.ok) consecutiveDenials = 0;
          // P7: Record & guard
          if (
            result.ok &&
            (result.name === "write_file" ||
              result.name === "edit_file" ||
              result.name === "apply_patch")
          ) {
            guard.recordFileModified();
          }

          // run_check answers ok:true even when the check failed; the guard must see the failure.
          const checkFailed =
            result.ok &&
            result.name === "run_check" &&
            readCheckOutcome(result.content).outcome !== "passed";
          const guardCheck = result.cancelled
            ? undefined
            : guard.recordCall(
                result.name,
                scheduledCalls.find((c) => c.callId === result.callId)?.args,
                result.ok && !checkFailed,
                resultKey(result),
              );
          if (result.ok && !result.cancelled) {
            // Progress is an answer not seen before in this run. The same output again is not
            // progress, whatever the call's risk level (a repeated command used to count).
            const key = `${result.name}#${resultKey(result)}`;
            if (!seenResults.has(key)) progress = true;
            seenResults.add(key);
          }
          if (guard.calmStreak >= 8) loopStrikes = 0;
          if (guardCheck?.systemNotice) {
            notices.push(guardCheck.systemNotice);
            loopStrikes = Math.max(loopStrikes, 1);
          }
          // The model sees the notice first: a block in the same batch waits for the next trigger.
          if (guardCheck?.blocked && notices.length === 0) {
            loopStrikes += 1;
            if (loopStrikes <= 2) {
              // Rung 2: the repeated call gets a result that says so.
              const what = `${result.name} with the same input`;
              const msg = `LOOP_DETECTED: you are repeating ${what}. It keeps giving the same outcome. Try ${loopSuggestion(guardCheck.reason)}.`;
              result.ok = false;
              result.content = msg;
              result.error = msg;
              result.code = "LOOP_DETECTED";
            } else if (
              loopStrikes === 3 &&
              (await askToContinue(`${result.name} keeps repeating`))
            ) {
              guard.reset();
              loopStrikes = 0;
            } else {
              blockedByGuard = true;
            }
          }
        }

        if (input.toolHooks && !result.cancelled) {
          await input.toolHooks.postToolUse({
            tool: result.name,
            args: scheduledCalls.find((c) => c.callId === result.callId)?.args,
            ok: result.ok,
            content: result.ok ? result.content : (result.error ?? result.content),
            sessionId,
          });
        }

        await settle(result.callId, async () => {
          if (result.cancelled) {
            await emitEvent("tool.cancelled", {
              callId: result.callId,
              name: result.name,
              partialOutput: result.content,
            });
          } else if (result.ok) {
            await emitEvent("tool.completed", {
              callId: result.callId,
              name: result.name,
              content: result.content,
              ok: true,
              artifactId: result.artifactId,
            });
          } else {
            await emitEvent("tool.failed", {
              callId: result.callId,
              name: result.name,
              error: result.error ?? result.content,
              code: result.code,
            });
          }
        });
      },
      (callId, stream, text) => {
        // Live output is for the UI only: not persisted, not sent to the model
        // (the tool result carries the final output).
        const outputEvt: RylowEvent = {
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "tool.output.delta",
          data: { callId, outputDelta: text, stream },
        };
        try {
          input.onEvent?.(outputEvt);
        } catch {
          // A failing display sink must not fail the running tool.
        }
      },
      // Once the guard blocks the run, later calls in the batch (writes too) do not start.
      () => blockedByGuard,
    );
    await settleRest();

    if (notices.length > 0) {
      await emitEvent("user.message", { text: notices.join("\n\n"), origin: "loop" });
    }

    return { results, stoppedForDenials, blockedByGuard, progress };
  };

  /**
   * Runs the configured check kinds through the normal tool path. Returns the
   * first failing check, or null when everything passed, was skipped, is not
   * configured, or could not run (reported as a warning, never a crash).
   */
  const runVerification = async (): Promise<FailingCheck | "cancelled" | null> => {
    const kinds = input.checks?.kinds ?? DEFAULT_VERIFY_KINDS;
    for (const kind of kinds) {
      const ledger = session.getState().ledger;
      const last = [...ledger.checks].reverse().find((c) => c.kind === kind);
      const passed = (last?.status as string | undefined) === "passed" || last?.status === "pass";
      if (last && passed && !isCheckStale(last, computeFilesVersion(ledger.filesChanged))) {
        continue;
      }

      let result: ExecutedToolResult | undefined;
      try {
        const batch = await runToolBatch(
          [{ id: generateEventId(), name: "run_check", args: { kind } }],
          true,
        );
        result = batch.results[0];
      } catch (err) {
        if (input.signal?.aborted) throw err;
        await emitWarning(
          `Verification check '${kind}' could not run: ${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }
      if (!result) continue; // refused by policy
      if (result.cancelled) return "cancelled";
      if (!result.ok) {
        // The check tool itself failed or was declined: nothing for the model to fix.
        await emitWarning(
          `Verification check '${kind}' did not run: ${result.error ?? result.content}`,
        );
        continue;
      }

      const read = readCheckOutcome(result.content);
      if (read.outcome === "failed") {
        const data = read.data as CheckData | undefined;
        return {
          kind,
          failures: data?.failures,
          message: data?.failures?.[0]?.message ?? `${kind} failed with status ${read.status}`,
        };
      }
      if (read.outcome === "unknown") {
        // Never count output we cannot read as a pass.
        return {
          kind,
          message: `${kind} check output could not be read; treat it as failed and run it again`,
        };
      }
    }
    return null;
  };

  const emitClassifiedError = async (classified: RylowError) => {
    await emitEvent("error.raised", {
      error: {
        code: classified.code,
        class: classified.class,
        userMessage: classified.userMessage,
        retryable: classified.retryable,
        audience: classified.audience,
        detail: classified.detail,
        hint: classified.hint,
        cause: classified.cause,
      },
    });
  };

  /**
   * Builds what the model sees this turn: the folded history with old tool
   * output stubbed (T0, request copy only), compacted to a summary when it
   * still does not fit (T1 + T2, recorded in the session), plus the ledger.
   * Never drops context silently: a failed compaction is reported and, when
   * the history does not fit, ends the run with an error.
   */
  const prepareContext = async (
    toolsJson: string,
    force: boolean,
  ): Promise<{
    messages: CanonicalMessage[];
    ledgerText: string;
    estimate: number;
    compacted: boolean;
    fatal?: string;
  }> => {
    let messages = session.getState().messages;
    let ledgerText = dynamicBlock();
    const fixed = () =>
      estimateTokens(systemText) + estimateTokens(toolsJson) + estimateTokens(ledgerText);
    const raw = () => fixed() + estimateMessagesTokens(messages);
    const scaled = () => Math.ceil(raw() * calibration);

    // UX3-B2: masks are remembered per session (maskState), so a result masked once is
    // masked the same way on every later request and the cached prefix stays stable.
    const thresholds = compactionThresholds(effective, { t0Share, t1Share });
    let needsCompaction = false;
    let newMasks: Record<string, string> = {};
    const applyT0 = () => {
      // One assembly point: result cap, masks, volatile block and the compaction verdict.
      const rc = buildRequestContext({
        staticSystemText: systemText,
        messages: session.getState().messages,
        toolsJson,
        maskState,
        effectiveTokens: effective,
        thresholds,
        calibration,
        force,
        ...volatileInput(),
      });
      messages = rc.maskedMessages;
      ledgerText = rc.volatileText;
      needsCompaction = rc.needsCompaction;
      newMasks = { ...newMasks, ...rc.addedMasks };
    };
    applyT0();

    let compacted = false;
    if ((force || needsCompaction) && (force || turn >= compactionRetryAt)) {
      try {
        const res = await compactSession({
          session,
          summarizer,
          workspaceRoot: input.projectRoot,
          recentTurns: force
            ? 1
            : (ctxSettings?.recentTurns ??
              recentTurnsForTail(session.getState().messages, undefined, 2, calibration)),
          signal: input.signal,
          baseTokens: fixed(),
          emit: (data) => emitEvent("context.compacted", data),
        });
        if (res) {
          compacted = true;
          pruneMasks();
          messages = session.getState().messages;
          ledgerText = dynamicBlock();
          applyT0();
          for (const w of res.warnings) await emitWarning(`Context compaction: ${w}`);
          if (res.fallbackUsed) {
            await emitWarning(
              "Context compaction: the summary model gave unusable output twice; a ledger-based summary was used instead.",
            );
          }
        }
      } catch (err) {
        if (input.signal?.aborted) throw err;
        compactionRetryAt = turn + COMPACTION_RETRY_TURNS;
        const why = err instanceof Error ? err.message : String(err);
        await emitWarning(`Context compaction failed; the history was kept unchanged. ${why}`);
        if (scaled() > effective) {
          return {
            messages,
            ledgerText,
            estimate: scaled(),
            compacted,
            fatal: `The conversation no longer fits the model's context window and compaction failed: ${why}`,
          };
        }
      }
    }
    lastRawEstimate = raw();
    // Persist new masks so a resumed session masks the same results the same way.
    if (Object.keys(newMasks).length > 0) await emitEvent("context.masks", { masks: newMasks });
    if (compacted || Object.keys(newMasks).length > 0) rebuildExpected = true;
    return { messages, ledgerText, estimate: scaled(), compacted };
  };

  /**
   * One extra request without tools: the model says what is done and what is left.
   * Returns "" when the request fails, so the caller falls back to the plain limit notice.
   */
  const wrapUpSummary = async (why: string): Promise<string> => {
    try {
      const history = convertHistory(session.getState().messages, {
        sourceModel: modelInfo.id,
        targetModel: modelInfo.id,
        targetProvider: modelInfo.provider,
        targetFamily: modelInfo.family,
        targetCaps: modelInfo.caps,
      });
      const ask: CanonicalMessage = {
        id: generateEventId(),
        role: "user",
        ts: new Date().toISOString(),
        content: [
          {
            type: "text",
            text: `${why} Do not call tools. In at most 6 short lines say what is done, what is left, and what to do next.`,
          },
        ],
      };
      const req: NormalizedRequest = {
        model: modelInfo,
        system: [{ text: systemText }],
        // Plain text history: a request with tool blocks but no tools is rejected by some providers.
        messages: textifyMessages([...history.messages, ask]),
        tools: [],
        toolChoice: "none",
        effort,
        maxOutputTokens: Math.min(1024, maxOutputTokens),
        metadata: { sessionId, agentId: "main", role: "main" },
      };
      let text = "";
      for await (const evt of deps.modelClient.stream(req, input.signal)) {
        if (evt.type === "text.delta") text += evt.text;
      }
      return text.trim();
    } catch {
      return "";
    }
  };

  try {
    while (turn <= maxTurns) {
      if (input.signal?.aborted) return await cancelRun();
      if (input.maxWallClockMs && Date.now() - runStartedAt > input.maxWallClockMs) {
        limitHit = "time";
        break;
      }
      if (input.maxTokens && runTokens + extra().tokens > input.maxTokens) {
        limitHit = "tokens";
        break;
      }

      const turnStartedEvt: RylowEvent = {
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "turn.started",
        data: { turnId: `turn_${turn}` },
      };
      await emit(turnStartedEvt);

      // P3 / P4: Assemble context & call model
      const state = session.getState();
      const currentModel = state.model.main || "default";

      const toolSpecs = profile.textTools ? [] : visibleSpecs();
      const toolsJson = JSON.stringify(toolSpecs);
      const forced = forceCompaction;
      forceCompaction = false;
      if (turn > 1) await refreshRepoMap();
      const stopCtxPrep = perf?.startTimer("context_prepare");
      const prepared = await prepareContext(toolsJson, forced);
      stopCtxPrep?.();
      if (perf?.enabled) {
        perf.setCounter("systemTokens", estimateTokens(systemText));
        perf.setCounter("toolTokens", estimateTokens(toolsJson));
        perf.setCounter("toolBytes", Buffer.byteLength(toolsJson));
        perf.setCounter("toolCount", toolSpecs.length);
        perf.setCounter("inputTokens", prepared.estimate);
      }
      const fatal =
        prepared.fatal ??
        (forced && !prepared.compacted && prepared.estimate > effective
          ? "The provider rejected the request as too large and there is not enough older history to compact."
          : undefined);
      if (fatal) {
        await emitClassifiedError(
          createRylowError({
            code: ErrorCode.CONTEXT_OVERFLOW,
            class: "context",
            retryable: false,
            userMessage: fatal,
            audience: "user",
          }),
        );
        await emitEvent("turn.completed", { turnId: `turn_${turn}`, status: "error" });
        await session.fsync();
        return { status: "error", exitCode: 1, turns: turn, events: collectedEvents };
      }

      // Per-turn manifest for /context (real window, real estimate).
      try {
        const packet = buildContextPacket({
          model: {
            contextWindow: modelInfo.contextWindow ?? UNKNOWN_CONTEXT_WINDOW,
            maxOutput: maxOutputTokens,
          },
          settings: {
            ...ctxSettings,
            reservedOutputTokens: maxOutputTokens,
            recentTurns: 1_000_000,
          },
          calibration,
          systemPrompt: systemText,
          toolsJson,
          ledger: session.getState().ledger,
          recentMessages: prepared.messages,
        });
        await emitEvent("context.manifest", {
          ...packet.manifest,
          model: modelInfo.id,
          effectiveTokens: effective,
          estimatedInput: prepared.estimate,
        });
      } catch {
        // The manifest is informational; a too-large fixed prefix surfaces as a provider error.
      }

      const historyConversion = convertHistory(prepared.messages, {
        sourceModel: currentModel,
        targetModel: modelInfo.id,
        targetProvider: modelInfo.provider,
        targetFamily: modelInfo.family,
        targetCaps: modelInfo.caps,
      });

      if (currentModel !== "default" && currentModel !== modelInfo.id) {
        const switchEvt: RylowEvent = {
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "model.switched",
          data: {
            previousModel: currentModel,
            newModel: modelInfo.id,
            droppedBlocks: historyConversion.droppedBlocks,
            mappedNames: historyConversion.mappedNames,
          },
        };
        await emit(switchEvt);
      }

      const normalizedReq: NormalizedRequest = {
        model: modelInfo,
        // Static prefix only; the per-turn block rides last on the final user turn.
        system: [{ text: systemText, cacheHint: true }],
        messages: attachVolatileTail(
          profile.textTools
            ? textifyMessages(historyConversion.messages)
            : historyConversion.messages,
          prepared.ledgerText,
        ),
        ...(profile.temperature !== undefined ? { temperature: profile.temperature } : {}),
        tools: toolSpecs,
        toolChoice: toolSpecs.length > 0 ? "auto" : "none",
        stop: input.stop,
        effort,
        maxOutputTokens,
        metadata: {
          sessionId,
          agentId: "main",
          role: "main",
        },
      };
      attachRequestPerf(normalizedReq, perf);

      let assistantContent: ContentBlock[] = [];
      const toolIndexToId = new Map<number, string>();
      const invalidArgsThisTurn = new Map<string, { code: string; error: string }>();
      let stopReason: string | undefined;
      let sawEnd = false;

      try {
        // settings routing.fallback applies unless the run's own routing names a chain.
        const settingsFallback = deps.fallbackModels?.length ? deps.fallbackModels : undefined;
        const routingConfig = input.routing
          ? {
              ...input.routing,
              ...(input.routing.fallback?.length || !settingsFallback
                ? {}
                : { fallback: settingsFallback }),
            }
          : {
              maxRetries: 5,
              retryBaseMs: 500,
              retryCapMs: 30000,
              ...(settingsFallback ? { fallback: settingsFallback } : {}),
            };

        const stopStream = perf?.startTimer("provider_stream");
        const stream = streamWithRetryAndFallback({
          modelClient: deps.modelClient,
          getModelClient: deps.getModelClient,
          resolveModel: deps.resolveModel,
          request: normalizedReq,
          signal: input.signal,
          routing: routingConfig,
          perf,
          onRetry: (attempt, delayMs, error) => {
            const status = buildRetryStatus(attempt, routingConfig.maxRetries ?? 5, delayMs, error);
            void emitEvent("provider.retry", {
              attempt: status.attempt,
              maxAttempts: status.maxAttempts,
              delayMs: status.delayMs,
              reason: status.reason,
              ...(status.provider ? { provider: status.provider } : {}),
              label: status.label,
            });
          },
          onFallback: async (fromProvider, toProvider, _fromModel, toModel, reason) => {
            const fallbackEvt: RylowEvent = {
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "provider.fallback",
              data: {
                fromProvider,
                toProvider,
                fromModel: _fromModel,
                toModel,
                reason,
              },
            };
            await emit(fallbackEvt);
          },
          onQuirk: async (param, note) => {
            const quirkEvt: RylowEvent = {
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "error.raised",
              data: {
                error: {
                  code: ErrorCode.PROVIDER_REQUEST_PARAM,
                  class: "provider",
                  userMessage: `Provider quirk repaired: ${note}`,
                  detail: `Stripped parameter: ${param}`,
                  retryable: false,
                  audience: "user",
                },
              },
            };
            await emit(quirkEvt);
          },
        });

        for await (const streamEvt of stream) {
          if (streamEvt.type === "text.delta") {
            const deltaEvt: RylowEvent = {
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "assistant.delta",
              data: { textDelta: streamEvt.text },
            };
            // Delts are not persisted to events.jsonl
            await emit(deltaEvt, false);
          } else if (streamEvt.type === "reasoning.delta") {
            // Reasoning text is for the UI only: shown live, never written to events.jsonl.
            if (streamEvt.text) {
              await emit(
                {
                  v: 1,
                  id: generateEventId(),
                  ts: new Date().toISOString(),
                  session: sessionId,
                  agent: "main",
                  type: "reasoning.delta",
                  data: { reasoningDelta: streamEvt.text },
                },
                false,
              );
            }
          } else if (streamEvt.type === "reasoning.done") {
            await emit(
              {
                v: 1,
                id: generateEventId(),
                ts: new Date().toISOString(),
                session: sessionId,
                agent: "main",
                type: "reasoning.message",
                data: { text: streamEvt.block.text },
              },
              false,
            );
          } else if (streamEvt.type === "usage") {
            const cacheKnown =
              streamEvt.usage.cacheReadTokens !== undefined ||
              streamEvt.usage.cacheWriteTokens !== undefined;
            const cache = cacheStats(
              {
                inputTokens: streamEvt.usage.inputTokens,
                cacheReadTokens: streamEvt.usage.cacheReadTokens,
                cacheWriteTokens: streamEvt.usage.cacheWriteTokens,
              },
              { previousPrefixTokens: lastInputTotal, expectedRebuild: rebuildExpected },
            );
            lastInputTotal =
              streamEvt.usage.inputTokens +
              (streamEvt.usage.cacheReadTokens ?? 0) +
              (streamEvt.usage.cacheWriteTokens ?? 0);
            rebuildExpected = false;
            const usageEvt: RylowEvent = {
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "usage.recorded",
              data: {
                inputTokens: streamEvt.usage.inputTokens,
                outputTokens: streamEvt.usage.outputTokens,
                cachedInputTokens: streamEvt.usage.cacheReadTokens,
                cacheWriteTokens: streamEvt.usage.cacheWriteTokens,
                ...(cacheKnown && cache.hitRate !== null
                  ? { cacheHitRate: cache.hitRate, cacheMiss: cache.unexpectedMiss }
                  : {}),
                reasoningTokens: streamEvt.usage.reasoningTokens,
                costUsd: streamEvt.usage.costUsd,
                costSource: streamEvt.usage.costSource,
                model: requestedModel || modelInfo.id,
                role: input.role ?? "main",
              },
            };
            await emit(usageEvt);
            runCostUsd += streamEvt.usage.costUsd ?? 0;
            runTokens += streamEvt.usage.inputTokens + streamEvt.usage.outputTokens;
            calibration = updateCalibration(
              calibration,
              streamEvt.usage.inputTokens +
                (streamEvt.usage.cacheReadTokens ?? 0) +
                (streamEvt.usage.cacheWriteTokens ?? 0),
              lastRawEstimate,
            );
          } else if (streamEvt.type === "tool_call.start") {
            toolIndexToId.set(streamEvt.index, streamEvt.id);
          } else if (streamEvt.type === "tool_call.end") {
            const id = toolIndexToId.get(streamEvt.index);
            if (id && !streamEvt.valid) {
              invalidArgsThisTurn.set(id, {
                code: "TOOL_ARGS_INVALID",
                error: `The arguments were not valid JSON: ${describeBadJson(streamEvt.argsRaw)}; resend the call with valid JSON.`,
              });
            }
          } else if (streamEvt.type === "end") {
            assistantContent = streamEvt.message.content;
            stopReason = streamEvt.stopReason;
            sawEnd = true;
          }
        }
        stopStream?.();

        // A stream that stops without an `end` event was cut off (dropped
        // connection): that is an error, not an empty final answer.
        if (!sawEnd && !input.signal?.aborted) {
          throw createRylowError({
            code: ErrorCode.PROVIDER_STREAM_TRUNCATED,
            class: "provider",
            retryable: true,
            userMessage: `The response stream from ${modelInfo.id} ended unexpectedly. Try again.`,
          });
        }
      } catch (err: unknown) {
        if (input.signal?.aborted) return await cancelRun();

        const classified = classifyProviderError(err, {
          provider: modelInfo.provider,
          model: modelInfo.id,
        });

        // The provider says the request is too big: compact once and retry.
        if (classified.code === ErrorCode.CONTEXT_OVERFLOW && overflowRecoveries < 1) {
          overflowRecoveries += 1;
          forceCompaction = true;
          await emitWarning("The provider reported a context overflow; compacting and retrying.");
          await emitEvent("turn.completed", { turnId: `turn_${turn}`, status: "error" });
          turn += 1;
          continue;
        }

        await emitClassifiedError(classified);
        return {
          status: "error",
          exitCode: 1,
          turns: turn,
          events: collectedEvents,
        };
      }

      overflowRecoveries = 0;

      // Aborted while streaming without an error: drop the partial answer.
      if (input.signal?.aborted && !sawEnd) return await cancelRun();

      // Models without native tool calling write their calls as text.
      if (profile.textTools) {
        const said = assistantContent
          .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
          .map((b) => b.text)
          .join("");
        // Call ids stay unique across runs of one session (turn numbers restart at 1 each run).
        const parsed = parseTextToolCalls(
          said,
          (n) => deps.toolRegistry.has(n),
          `tc${turn}_${crypto.randomBytes(3).toString("hex")}`,
        );
        if (parsed.calls.length > 0) {
          assistantContent = [
            ...(parsed.text ? [{ type: "text" as const, text: parsed.text }] : []),
            ...parsed.calls.map((c) => ({
              type: "tool_call" as const,
              id: c.id,
              name: c.name,
              args: c.args,
            })),
          ];
          for (const c of parsed.calls) {
            if (c.invalid) {
              invalidArgsThisTurn.set(c.id, {
                code: "TOOL_ARGS_INVALID",
                error: `The arguments were not valid JSON: ${c.invalid}; resend the call with valid JSON.`,
              });
            }
          }
          stopReason = "tool_use";
        }
      }

      // Persist final assistant message
      const assistantEvt: RylowEvent = {
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "assistant.message",
        data: {
          content: assistantContent,
        },
      };
      await emit(assistantEvt);

      // Extract tool calls from assistant message
      const toolCallBlocks = assistantContent.filter(
        (b): b is ToolCallBlock => b.type === "tool_call",
      );
      for (const call of toolCallBlocks) openCalls.set(call.id, call.name);
      if (profile.oneToolPerTurn) {
        for (const surplus of toolCallBlocks.slice(1)) {
          invalidArgsThisTurn.set(surplus.id, {
            code: "TOOL_NOT_RUN",
            error:
              "NOT_EXECUTED: call one tool per turn. Call this one again after the first result.",
          });
        }
      }
      const responseText = assistantContent
        .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      if (responseText.trim()) lastText = responseText;
      const hitOutputLimit = stopReason === "max_tokens" || stopReason === "length";

      // The provider refused: this is not an answer, and its tool calls must not run.
      if (stopReason === "refusal") {
        const userMessage = `${modelInfo.id} refused this request.${responseText ? ` ${responseText.slice(0, 300)}` : ""}`;
        await closeOpenCalls({
          code: ErrorCode.PROVIDER_REFUSAL,
          error: "NOT_EXECUTED: the model refused this request",
        });
        await emitEvent("error.raised", {
          error: {
            code: ErrorCode.PROVIDER_REFUSAL,
            class: "provider",
            userMessage,
            retryable: false,
            audience: "user",
          },
        });
        await emitEvent("turn.completed", { turnId: `turn_${turn}`, status: "error" });
        await session.fsync();
        return {
          status: "error",
          exitCode: 1,
          finalAnswer: userMessage,
          turns: turn,
          events: collectedEvents,
        };
      }

      // Cost budget: once exceeded, do no further work (a finished answer still counts).
      if (
        maxCostUsd !== null &&
        totalCost() > maxCostUsd &&
        (toolCallBlocks.length > 0 || hitOutputLimit)
      ) {
        const stopMessage = `Stopped: this run cost $${totalCost().toFixed(4)}, over the $${maxCostUsd} limit (budget.maxCostUsd).`;
        await closeOpenCalls({
          code: ErrorCode.BUDGET_COST_EXCEEDED,
          error: `NOT_EXECUTED: ${stopMessage}`,
        });
        await emitEvent("budget.exceeded", {
          metric: "cost",
          used: totalCost(),
          limit: maxCostUsd,
        });
        await emitEvent("turn.completed", { turnId: `turn_${turn}`, status: "error" });
        await session.fsync();
        return {
          status: "budget_exceeded",
          exitCode: 5,
          finalAnswer: stopMessage,
          turns: turn,
          events: collectedEvents,
        };
      }

      // Output limit hit mid-answer: ask the model to continue (bounded).
      if (hitOutputLimit && toolCallBlocks.length === 0 && continuations < MAX_CONTINUATIONS) {
        continuations += 1;
        partialAnswer += responseText;
        await emit({
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "user.message",
          data: { text: CONTINUE_PROMPT, origin: "loop" },
        });
        await emit({
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "turn.completed",
          data: { turnId: `turn_${turn}`, status: "success" },
        });
        turn += 1;
        continue;
      }

      // Output limit hit while writing tool calls: their arguments are probably
      // cut off, so never execute them. Answer each call with an error instead.
      if (hitOutputLimit && toolCallBlocks.length > 0) {
        for (const call of toolCallBlocks) {
          await emit({
            v: 1,
            id: generateEventId(),
            ts: new Date().toISOString(),
            session: sessionId,
            agent: "main",
            type: "tool.failed",
            data: {
              callId: call.id,
              name: call.name,
              error: TOOL_ARGS_TRUNCATED_MESSAGE,
              code: "TOOL_ARGS_TRUNCATED",
            },
          });
        }
        await emit({
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "turn.completed",
          data: { turnId: `turn_${turn}`, status: "error" },
        });
        partialAnswer = "";
        continuations = 0;
        turn += 1;
        continue;
      }

      const answerPrefix = partialAnswer;
      partialAnswer = "";
      continuations = 0;

      // P8 / P9: Final answer (no tool calls)
      if (toolCallBlocks.length === 0) {
        finalAnswer = answerPrefix + responseText;
        if (!finalAnswer.trim() && lastText.trim()) finalAnswer = lastText.trim();

        // Verify-after-edit (AGENT_LOOP §3 P8): only when this run changed files.
        const verifyOnFinish = input.checks?.verifyOnFinish ?? true;
        if (verifyOnFinish && runChangedFiles() && deps.toolRegistry.has("run_check")) {
          const failingCheck = await runVerification();
          if (failingCheck === "cancelled" || input.signal?.aborted) return await cancelRun();

          if (failingCheck) {
            const maxFixAttempts = input.checks?.maxFixAttempts ?? 3;
            fixAttempts += 1;

            if (fixAttempts <= maxFixAttempts) {
              // Structured failure feedback, tagged as loop-generated.
              const failureLines =
                failingCheck.failures
                  ?.slice(0, 5)
                  .map((f) => `  ${f.file ? `${f.file}:${f.line ?? 1} ` : ""}${f.message}`)
                  .join("\n") ?? `  ${failingCheck.message}`;

              await emitEvent("user.message", {
                text: `Verification failed (attempt ${fixAttempts}/${maxFixAttempts}).\n- ${failingCheck.kind}: FAILED\n${failureLines}\nFix the root cause; do not weaken or skip tests.`,
                origin: "loop",
              });
              await emitEvent("turn.completed", { turnId: `turn_${turn}`, status: "error" });
              turn += 1;
              continue; // Continue loop for self-correction
            }

            // Max fix attempts exhausted -> Stop with Blocked report (exit code 4)
            await emitEvent("agent.failed", {
              agentId: "main",
              error: `Verification failed after ${maxFixAttempts} attempts: ${failingCheck.kind} failed`,
            });
            await emitEvent("turn.completed", { turnId: `turn_${turn}`, status: "error" });
            await session.fsync();

            return {
              status: "blocked_checks",
              exitCode: 4,
              finalAnswer: `Blocked: verification failed after ${maxFixAttempts} fix attempts (${failingCheck.kind}): ${failingCheck.message}`,
              turns: turn,
              events: collectedEvents,
            };
          }
        }

        // Verified or no checks required -> emit agent.completed success
        await emitEvent("agent.completed", {
          agentId: "main",
          status: "success",
          summary: finalAnswer || "Task completed",
        });
        await emitEvent("turn.completed", { turnId: `turn_${turn}`, status: "success" });
        await session.fsync();

        // The model ended by asking the user something and did no work: it waits for an answer.
        const askedQuestion = !runChangedFiles() && /\?\s*$/.test(finalAnswer.trim());
        return {
          status: askedQuestion ? "needs_input" : "done",
          exitCode: askedQuestion ? 3 : 0,
          finalAnswer,
          ...(askedQuestion ? { askedUser: true } : {}),
          turns: turn,
          events: collectedEvents,
        };
      }

      // P5 / P6: Tool execution phase
      const toolPhase = await runToolBatch(toolCallBlocks, false, invalidArgsThisTurn);

      if (toolPhase.stoppedForDenials) {
        const stopMessage = `Stopped after ${MAX_CONSECUTIVE_DENIALS} consecutive policy denials. Change the approval mode or adjust the request, then try again.`;
        await closeOpenCalls({
          code: "POLICY_DENIED",
          error: `NOT_EXECUTED: ${stopMessage}`,
        });
        await emitEvent("agent.failed", { agentId: "main", error: stopMessage });
        await emitEvent("turn.completed", { turnId: `turn_${turn}`, status: "error" });
        await session.fsync();
        return {
          status: "policy_denied",
          exitCode: 6,
          finalAnswer: `POLICY_DENIED: ${stopMessage}`,
          turns: turn,
          events: collectedEvents,
        };
      }

      if (input.signal?.aborted) return await cancelRun();
      const isBlockedByGuard = toolPhase.blockedByGuard;

      const turnCompletedEvt: RylowEvent = {
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "turn.completed",
        data: {
          turnId: `turn_${turn}`,
          status: isBlockedByGuard ? "error" : "success",
        },
      };
      await emit(turnCompletedEvt);

      if (isBlockedByGuard) {
        const agentFailedEvt: RylowEvent = {
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "agent.failed",
          data: {
            agentId: "main",
            error: "Doom-loop guard triggered after repeated action or failure pattern",
          },
        };
        await emit(agentFailedEvt);
        await session.fsync();
        return {
          status: "blocked_loop",
          exitCode: 4,
          finalAnswer: LOOP_STOP_MESSAGE,
          turns: turn,
          events: collectedEvents,
        };
      }

      // Turn-level loop signals.
      const norm = normalizeChant(responseText);
      recentAssistantTexts.push(norm.length >= 20 ? norm : "");
      if (recentAssistantTexts.length > 3) recentAssistantTexts.shift();
      turnsWithoutProgress = toolPhase.progress ? 0 : turnsWithoutProgress + 1;
      let turnLoop: { what: string; advice: string } | undefined;
      if (
        recentAssistantTexts.length === 3 &&
        recentAssistantTexts[0] !== "" &&
        recentAssistantTexts.every((t) => t === recentAssistantTexts[0])
      ) {
        turnLoop = {
          what: "you wrote the same message three times",
          advice: "doing the next step instead of describing it, or ask the user",
        };
        recentAssistantTexts.length = 0;
      } else if (turnsWithoutProgress >= NO_PROGRESS_TURNS) {
        turnLoop = {
          what: `${turnsWithoutProgress} turns passed with no edit and nothing new learned`,
          advice: "making an edit, or tell the user what blocks you",
        };
        turnsWithoutProgress = 0;
      } else if (mistakes >= MAX_MISTAKES) {
        turnLoop = {
          what: `${mistakes} tool calls in a row were invalid`,
          advice: "checking the tool names and argument types, one call at a time",
        };
        mistakes = 0;
      }
      if (turnLoop && (await climbLoopLadder(turnLoop.what, turnLoop.advice)) === "stop") {
        await emitEvent("agent.failed", { agentId: "main", error: LOOP_STOP_MESSAGE });
        await session.fsync();
        return {
          status: "blocked_loop",
          exitCode: 4,
          finalAnswer: LOOP_STOP_MESSAGE,
          turns: turn,
          events: collectedEvents,
        };
      }

      // Steering: what the user typed meanwhile joins the conversation now.
      let steering: string[] = [];
      try {
        steering = input.pendingUserMessages?.() ?? [];
      } catch {
        // a failing queue must not stop the run
      }
      for (const text of steering) {
        if (text.trim()) await emitEvent("user.message", { text, origin: "user" });
      }

      turn += 1;
    }
  } catch (err) {
    // Never leave the session with tool calls that have no result: the next
    // request would be rejected by the provider.
    if (input.signal?.aborted) return await cancelRun();
    const reason = err instanceof Error ? err.message : String(err);
    await closeOpenCalls({ code: "TOOL_INTERRUPTED", error: `TOOL_INTERRUPTED: ${reason}` });
    throw err;
  }

  // A limit was reached: the model writes a short summary (one extra request, no tools),
  // then control goes back to the user instead of the run failing.
  const limitText =
    limitHit === "time"
      ? `Reached the time limit (${Math.round((input.maxWallClockMs ?? 0) / 60000)} min).`
      : limitHit === "tokens"
        ? `Reached the token limit (${input.maxTokens}).`
        : `Reached the turn limit (${maxTurns}).`;
  const metric = limitHit === "time" ? "wallclock" : limitHit === "tokens" ? "tokens" : "turns";
  await emitEvent("budget.exceeded", {
    metric,
    used:
      limitHit === "time"
        ? Date.now() - runStartedAt
        : limitHit === "tokens"
          ? runTokens + extra().tokens
          : maxTurns,
    limit:
      limitHit === "time"
        ? (input.maxWallClockMs ?? 0)
        : limitHit === "tokens"
          ? (input.maxTokens ?? 0)
          : maxTurns,
  });
  const summary = await wrapUpSummary(limitText);
  const notice = `${summary ? `${summary}\n\n` : ""}${limitText} Say "continue" to keep going.`;
  await emitEvent("assistant.message", { content: [{ type: "text", text: summary || notice }] });
  await session.fsync();

  return {
    status: "needs_input",
    exitCode: 3,
    finalAnswer: notice,
    turns: Math.min(turn, maxTurns),
    events: collectedEvents,
  };
}
