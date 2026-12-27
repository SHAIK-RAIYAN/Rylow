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
import {
  type ExecutedToolResult,
  type ScheduledToolCall,
  ToolExecutor,
} from "../tools/executor.js";
import { classifyPromptIntent } from "./conversational.js";
import { DoomLoopGuard } from "./guards.js";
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
  const perf = input.perf;
  const stopTurn = perf?.startTimer("turn_total");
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
  const effort =
    input.effort &&
    validateEffortLevel(modelInfo as unknown as CatalogModelInfo, input.effort).valid
      ? (input.effort.toLowerCase() as Effort)
      : undefined;
  const executor = new ToolExecutor(deps.toolRegistry, {
    sessionIndex: deps.sessionIndex,
    orchestrator: deps.orchestrator,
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
    input.onEvent?.(event);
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
    stopTurn?.();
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
  let finalAnswer: string | undefined;
  // Text of answers cut off by the output limit, awaiting their continuation.
  let partialAnswer = "";
  let continuations = 0;
  // Provider-reported cost of this run so far (settings.budget.maxCostUsd).
  let runCostUsd = 0;

  // Classify conversational intent before building repo map or calling the provider.
  const intentResult = classifyPromptIntent(input.prompt);
  const fastPathEnabled = input.greetingFastPath === true;
  if (fastPathEnabled && intentResult.intent === "greeting" && intentResult.reply) {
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
    stopTurn?.();
    return { status: "done", exitCode: 0, finalAnswer: reply, turns: 1, events: collectedEvents };
  }

  // ---- Context management (P10-T03) ----
  const systemText = input.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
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

  /**
   * Runs one batch of tool calls: propose -> policy -> approval -> checkpoint
   * -> execute. A `verification` batch holds checks the loop itself runs: it is
   * skipped silently when policy refuses it, creates no checkpoint, and never
   * feeds the doom-loop guard or the denial count.
   */
  const runToolBatch = async (
    calls: Array<{ id: string; name: string; args: unknown }>,
    verification: boolean,
  ): Promise<{
    results: ExecutedToolResult[];
    stoppedForDenials: boolean;
    blockedByGuard: boolean;
  }> => {
    const scheduledCalls: ScheduledToolCall[] = [];
    let stoppedForDenials = false;

    for (const call of calls) {
      const reg = deps.toolRegistry.get(call.name);
      const risk: RiskLevel =
        reg?.contract.riskOf?.(call.args, { workspaceRoot: input.projectRoot }) ??
        reg?.contract.risk ??
        "R1";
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
        const subRisk =
          subReg?.contract.riskOf?.(sub.input, { workspaceRoot: input.projectRoot }) ??
          subReg?.contract.risk ??
          "R1";
        // batch itself refuses anything above R0, so don't prompt for those calls.
        if (subRisk !== "R0") continue;
        const subDecision = evaluate(sub.tool, sub.input, subRisk);
        if (EFFECT_RANK[subDecision.effect] > EFFECT_RANK[policyDecision.effect]) {
          policyDecision = subDecision;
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

      if (policyDecision.effect === "deny") {
        // Tell the model why and let it adapt; only repeated denials stop the run.
        consecutiveDenials += 1;
        await emitEvent("tool.failed", {
          callId: call.id,
          name: call.name,
          error: policyDenialMessage(call.name, effectiveMode, policyDecision),
          code: policyDecision.code ?? "POLICY_DENIED",
        });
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
          await emitEvent("tool.failed", {
            callId: call.id,
            name: call.name,
            error: `NEEDS_APPROVAL: "${call.name}" needs approval in ${effectiveMode} mode, but there is no approval handler; run in a mode that allows this action.`,
            code: "NEEDS_APPROVAL",
          });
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
          promptOptions: ["approve_once", "deny"],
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
          await emitEvent("tool.failed", {
            callId: call.id,
            name: call.name,
            error: `POLICY_DENIED: ${reason}`,
            code: "POLICY_DENIED",
          });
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
      return { results: [], stoppedForDenials, blockedByGuard: false };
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

          const guardCheck = guard.recordCall(
            result.name,
            scheduledCalls.find((c) => c.callId === result.callId)?.args,
            result.ok,
          );
          if (guardCheck.systemNotice) {
            notices.push(guardCheck.systemNotice);
          }
          if (guardCheck.blocked) {
            blockedByGuard = true;
          }
        }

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
    );

    if (notices.length > 0) {
      await emitEvent("user.message", { text: notices.join("\n\n"), origin: "loop" });
    }

    return { results, stoppedForDenials, blockedByGuard };
  };

  /**
   * Runs the configured check kinds through the normal tool path. Returns the
   * first failing check, or null when everything passed, was skipped, is not
   * configured, or could not run (reported as a warning, never a crash).
   */
  const runVerification = async (): Promise<FailingCheck | null> => {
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
      if (result.cancelled) return null;
      if (!result.ok) {
        // The check tool itself failed or was declined: nothing for the model to fix.
        await emitWarning(
          `Verification check '${kind}' did not run: ${result.error ?? result.content}`,
        );
        continue;
      }

      let data: CheckData | undefined;
      try {
        data = JSON.parse(result.content) as CheckData;
      } catch {
        data = undefined;
      }
      if (data?.status === "failed" || data?.status === "error" || data?.status === "timeout") {
        return {
          kind,
          failures: data.failures,
          message: data.failures?.[0]?.message ?? `${kind} failed with status ${data.status}`,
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

  try {
    while (turn <= maxTurns) {
      if (input.signal?.aborted) return await cancelRun();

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

      const toolSpecs = deps.toolRegistry.toToolSpecs();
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
        messages: attachVolatileTail(historyConversion.messages, prepared.ledgerText),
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
      let stopReason: string | undefined;
      let sawEnd = false;

      try {
        const routingConfig = input.routing ?? {
          maxRetries: 5,
          retryBaseMs: 500,
          retryCapMs: 30000,
        };

        const stopStream = perf?.startTimer("provider_stream");
        const stream = streamWithRetryAndFallback({
          modelClient: deps.modelClient,
          getModelClient: deps.getModelClient,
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
            calibration = updateCalibration(
              calibration,
              streamEvt.usage.inputTokens +
                (streamEvt.usage.cacheReadTokens ?? 0) +
                (streamEvt.usage.cacheWriteTokens ?? 0),
              lastRawEstimate,
            );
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

        const errorRaisedEvt: RylowEvent = {
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "error.raised",
          data: {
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
          },
        };
        await emit(errorRaisedEvt);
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
      const responseText = assistantContent
        .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n");
      const hitOutputLimit = stopReason === "max_tokens" || stopReason === "length";

      // Cost budget: once exceeded, do no further work (a finished answer still counts).
      if (
        maxCostUsd !== null &&
        runCostUsd > maxCostUsd &&
        (toolCallBlocks.length > 0 || hitOutputLimit)
      ) {
        const stopMessage = `Stopped: this run cost $${runCostUsd.toFixed(4)}, over the $${maxCostUsd} limit (budget.maxCostUsd).`;
        await closeOpenCalls({
          code: ErrorCode.BUDGET_COST_EXCEEDED,
          error: `NOT_EXECUTED: ${stopMessage}`,
        });
        await emitEvent("budget.exceeded", { metric: "cost", used: runCostUsd, limit: maxCostUsd });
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

        // Verify-after-edit (AGENT_LOOP §3 P8): only when this run changed files.
        const verifyOnFinish = input.checks?.verifyOnFinish ?? true;
        if (verifyOnFinish && runChangedFiles() && deps.toolRegistry.has("run_check")) {
          const failingCheck = await runVerification();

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

        return {
          status: "done",
          exitCode: 0,
          finalAnswer,
          turns: turn,
          events: collectedEvents,
        };
      }

      // P5 / P6: Tool execution phase
      const toolPhase = await runToolBatch(toolCallBlocks, false);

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
          turns: turn,
          events: collectedEvents,
        };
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

  // Turn limit reached: hand control back to the user instead of failing.
  const notice = `Reached the turn limit (${maxTurns}). Say "continue" to keep going.`;
  await emitEvent("budget.exceeded", { metric: "turns", used: maxTurns, limit: maxTurns });
  await emitEvent("assistant.message", { content: [{ type: "text", text: notice }] });
  await session.fsync();

  return {
    status: "needs_input",
    exitCode: 3,
    finalAnswer: notice,
    turns: maxTurns,
    events: collectedEvents,
  };
}
