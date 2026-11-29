import {
  classifyProviderError,
  convertHistory,
  defaultModelCatalog,
  defaultRegistry,
  type ModelInfo,
  type NormalizedRequest,
  streamWithRetryAndFallback,
  validateEffortLevel,
} from "@rylow/ai";
import {
  type ApprovalMode,
  type ContentBlock,
  ErrorCode,
  generateEventId,
  type ModelInfo as ProtocolModelInfo,
  type RiskLevel,
  RylowError,
  type RylowEvent,
  type ToolCallBlock,
} from "@rylow/protocol";
import { computeFilesVersion, isCheckStale } from "../context/ledger.js";
import { PolicyEngine } from "../policy/engine.js";
import { SessionStore } from "../session/store.js";
import { type ScheduledToolCall, ToolExecutor } from "../tools/executor.js";
import { DoomLoopGuard } from "./guards.js";
import type { RunInput, RunnerDeps, RunOutcome } from "./types.js";

function resolveProviderForModel(modelRef: string): string | undefined {
  if (!modelRef) return undefined;
  if (modelRef.includes("/")) {
    const raw = modelRef.slice(0, modelRef.indexOf("/")).toLowerCase();
    return raw === "gemini" ? "google" : raw;
  }
  const catalogMatch = defaultModelCatalog
    .listModels({ includeUnlisted: true })
    .find((m) => m.id === modelRef || m.ref === modelRef);
  if (catalogMatch?.provider) {
    return catalogMatch.provider;
  }
  if (
    modelRef === "default" ||
    modelRef === "mock-model" ||
    modelRef === "scripted-mock" ||
    modelRef.startsWith("mock")
  ) {
    return "mock";
  }
  return undefined;
}

function normalizeLoopModelInfo(
  provided: ModelInfo | ProtocolModelInfo | undefined,
  requestedModel: string,
): ModelInfo {
  if (provided) {
    const rawId =
      provided.ref ||
      (requestedModel.includes("/") ? requestedModel : provided.id) ||
      requestedModel;
    const slashProvider = rawId.includes("/")
      ? rawId.slice(0, rawId.indexOf("/")).toLowerCase()
      : undefined;
    const provider =
      provided.provider ?? (slashProvider === "gemini" ? "google" : slashProvider) ?? "openai";
    const family = provided.family ?? defaultRegistry.get(provider)?.family ?? "openai-chat";
    return {
      ...provided,
      id: rawId,
      name: provided.name ?? provided.displayName ?? rawId,
      provider,
      family,
      contextWindow: provided.contextWindow ?? null,
      maxOutput: provided.maxOutput ?? null,
      cost: provided.cost as ModelInfo["cost"],
      caps: {
        tools: provided.caps?.tools ?? true,
        parallelTools: provided.caps?.parallelTools ?? true,
        reasoning: provided.caps?.reasoning ?? false,
        toolChoice:
          typeof provided.caps?.toolChoice === "boolean" ? provided.caps.toolChoice : undefined,
        samplingParams: provided.caps?.samplingParams,
        prefill: provided.caps?.prefill,
        thinkingDisable: provided.caps?.thinkingDisable,
        streaming: provided.caps?.streaming,
        forcedToolChoice: provided.caps?.forcedToolChoice,
        vision: provided.caps?.vision,
        jsonSchema: provided.caps?.jsonSchema,
        promptCache: provided.caps?.promptCache,
      },
    };
  }

  const provider = resolveProviderForModel(requestedModel);
  if (!provider) {
    throw new RylowError({
      code: ErrorCode.MODEL_UNRESOLVED,
      class: "config",
      retryable: false,
      userMessage: `MODEL_UNRESOLVED: Cannot determine provider for model '${requestedModel}'. Pass 'provider/model' or supply ModelInfo.`,
      audience: "user",
    });
  }

  const family = defaultRegistry.get(provider)?.family ?? "openai-chat";
  return {
    id: requestedModel,
    name: requestedModel,
    provider,
    family,
    contextWindow: 32768,
    maxOutput: 8192,
    caps: {
      tools: true,
      parallelTools: true,
      reasoning: false,
    },
  };
}

/**
 * Runs the single-agent turn loop according to CANONICAL_SPEC §8 and AGENT_LOOP.md.
 */
export async function runAgent(input: RunInput, deps: RunnerDeps): Promise<RunOutcome> {
  const session =
    input.session ??
    (await SessionStore.create({
      projectRoot: input.projectRoot,
      model: input.model ?? "default",
      mode: input.mode ?? "ask",
    }));

  const sessionId = session.getState().meta.id;
  const maxTurns = input.maxTurns ?? input.settings?.agent?.maxTurns ?? 200;
  const maxCostUsd =
    input.maxCostUsd !== undefined ? input.maxCostUsd : (input.settings?.agent?.maxCostUsd ?? null);
  let cumulativeCostUsd = session.getState().usage.estimatedCostUsd ?? 0;
  const executor = new ToolExecutor(deps.toolRegistry);
  const guard = new DoomLoopGuard();
  const collectedEvents: RylowEvent[] = [];

  const emit = async (event: RylowEvent, persist = true) => {
    if (persist) {
      collectedEvents.push(event);
      await session.append(event);
    }
    input.onEvent?.(event);
  };

  // P0 / P1: Emit initial user message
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

  let turn = 1;
  let fixAttempts = 0;
  let maxTokenContinuations = 0;
  let consecutiveDenials = 0;
  let finalAnswer: string | undefined;

  const initialFilesChanged = session.getState().ledger?.filesChanged ?? [];
  const changedAtStart = new Set(
    initialFilesChanged.map((f: unknown) =>
      typeof f === "string" ? f : ((f as { path?: string })?.path ?? ""),
    ),
  );

  while (turn <= maxTurns) {
    if (input.signal?.aborted) {
      const turnCancelledEvt: RylowEvent = {
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "turn.completed",
        data: { turnId: `turn_${turn}`, status: "cancelled" },
      };
      await emit(turnCancelledEvt);
      return {
        status: "cancelled",
        exitCode: 130,
        turns: turn,
        events: collectedEvents,
      };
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
    const requestedModel = input.model || currentModel;
    const modelInfo = normalizeLoopModelInfo(input.modelInfo, requestedModel);

    const toolSpecs = deps.toolRegistry.toToolSpecs();

    const historyConversion = convertHistory(state.messages, {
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

    const maxOutputTokens = input.maxOutputTokens ?? Math.min(modelInfo.maxOutput ?? 16384, 64000);

    const normalizedReq: NormalizedRequest = {
      model: modelInfo,
      system: [
        {
          text:
            input.systemPrompt ?? "You are Rylow, an expert autonomous terminal AI coding agent.",
        },
      ],
      messages: historyConversion.messages,
      tools: toolSpecs,
      toolChoice: toolSpecs.length > 0 ? "auto" : "none",
      stop: input.stop,
      maxOutputTokens,
      metadata: {
        sessionId,
        agentId: "main",
        role: "main",
      },
    };

    if (input.effort) {
      const effortValidation = validateEffortLevel(
        modelInfo as unknown as ProtocolModelInfo,
        input.effort,
      );
      if (effortValidation.valid) {
        normalizedReq.effort = input.effort as NormalizedRequest["effort"];
      }
    }

    let assistantContent: ContentBlock[] = [];
    let stopReason = "end_turn";
    let sawEnd = false;

    try {
      const routingConfig = input.routing ?? {
        maxRetries: 5,
        retryBaseMs: 500,
        retryCapMs: 30000,
      };

      const stream = streamWithRetryAndFallback({
        modelClient: deps.modelClient,
        getModelClient: deps.getModelClient,
        request: normalizedReq,
        signal: input.signal,
        routing: routingConfig,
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
        } else if (streamEvt.type === "usage") {
          const costDelta = streamEvt.usage.costUsd ?? 0;
          cumulativeCostUsd += costDelta;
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
              costUsd: streamEvt.usage.costUsd,
            },
          };
          await emit(usageEvt);

          if (maxCostUsd !== null && maxCostUsd !== undefined && cumulativeCostUsd > maxCostUsd) {
            const costBudgetEvt: RylowEvent = {
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "budget.exceeded",
              data: {
                metric: "cost",
                used: cumulativeCostUsd,
                limit: maxCostUsd,
              },
            };
            await emit(costBudgetEvt);
            await emit({
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "turn.completed",
              data: { turnId: `turn_${turn}`, status: "error" },
            });
            await session.fsync();
            return {
              status: "budget_exceeded",
              exitCode: 5,
              finalAnswer: `Budget exceeded: cumulative cost ($${cumulativeCostUsd.toFixed(4)}) exceeded limit ($${maxCostUsd.toFixed(4)}).`,
              turns: turn,
              events: collectedEvents,
            };
          }
        } else if (streamEvt.type === "end") {
          assistantContent = streamEvt.message.content;
          stopReason = streamEvt.stopReason;
          sawEnd = true;
        }
      }

      if (!sawEnd) {
        throw new RylowError({
          code: ErrorCode.PROVIDER_STREAM_TRUNCATED,
          class: "provider",
          retryable: true,
          userMessage:
            "Provider stream ended unexpectedly without a completion event (PROVIDER_STREAM_TRUNCATED).",
          audience: "user",
        });
      }
    } catch (err: unknown) {
      if (input.signal?.aborted) {
        await emit({
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "turn.completed",
          data: { turnId: `turn_${turn}`, status: "cancelled" },
        });
        await session.fsync();
        return {
          status: "cancelled",
          exitCode: 130,
          turns: turn,
          events: collectedEvents,
        };
      }

      const classified = classifyProviderError(err, {
        provider: modelInfo.provider,
        model: modelInfo.id,
      });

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
      await emit({
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "turn.completed",
        data: { turnId: `turn_${turn}`, status: "error" },
      });
      await session.fsync();
      return {
        status: "error",
        exitCode: 1,
        turns: turn,
        events: collectedEvents,
      };
    }

    if (input.signal?.aborted) {
      await emit({
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "turn.completed",
        data: { turnId: `turn_${turn}`, status: "cancelled" },
      });
      await session.fsync();
      return {
        status: "cancelled",
        exitCode: 130,
        turns: turn,
        events: collectedEvents,
      };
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
    const isLengthTruncated = stopReason === "max_tokens" || (stopReason as string) === "length";

    // P3-T03: Handle output truncated mid-tool-call without executing partial args
    if (isLengthTruncated && toolCallBlocks.length > 0) {
      for (const call of toolCallBlocks) {
        const failedEvt: RylowEvent = {
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "tool.failed",
          data: {
            callId: call.id,
            name: call.name,
            error:
              "TOOL_ARGS_TRUNCATED: your output hit the token limit; split the content into smaller edits.",
            code: "TOOL_ARGS_TRUNCATED",
          },
        };
        await emit(failedEvt);
      }

      const turnTruncatedEvt: RylowEvent = {
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "turn.completed",
        data: { turnId: `turn_${turn}`, status: "error" },
      };
      await emit(turnTruncatedEvt);
      turn += 1;
      continue;
    }

    // P8 / P9: Final answer (no tool calls)
    if (toolCallBlocks.length === 0) {
      if (isLengthTruncated && maxTokenContinuations < 2) {
        maxTokenContinuations += 1;
        const contEvt: RylowEvent = {
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "user.message",
          data: {
            text: "Continue exactly where you stopped. Do not repeat what you already wrote.",
          },
        };
        await emit(contEvt);

        const turnContEvt: RylowEvent = {
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "turn.completed",
          data: { turnId: `turn_${turn}`, status: "success" },
        };
        await emit(turnContEvt);
        turn += 1;
        continue;
      }

      maxTokenContinuations = 0;
      finalAnswer = assistantContent
        .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n");

      // Verify-after-edit phase (P04-T06)
      const verifyAfterEdit = input.checks?.verifyAfterEdit ?? input.checks?.verifyOnFinish ?? true;
      const ledger = session.getState().ledger;
      const currentFiles = ledger?.filesChanged ?? [];
      const hasNewChangedFiles = currentFiles.some((f: unknown) => {
        const p = typeof f === "string" ? f : ((f as { path?: string })?.path ?? "");
        return p && !changedAtStart.has(p);
      });

      if (verifyAfterEdit && hasNewChangedFiles && deps.toolRegistry.has("run_check")) {
        let failingCheck: {
          kind: string;
          summary?: { failed?: number | undefined; errors?: number | undefined } | undefined;
          failures?:
            | Array<{ file?: string | undefined; line?: number | undefined; message: string }>
            | undefined;
          message: string;
        } | null = null;
        const checkTool = deps.toolRegistry.get("run_check");

        if (checkTool) {
          const kindsToCheck = input.checks?.verifyKinds ?? ["typecheck", "test"];
          const curFilesVersion = computeFilesVersion(currentFiles);

          for (const kind of kindsToCheck) {
            // Skip a kind if its last ledger entry passed and !isCheckStale
            const existingChecks = ledger.checks ?? [];
            const lastCheckForKind = [...existingChecks].reverse().find((c) => c.kind === kind);
            if (
              lastCheckForKind &&
              lastCheckForKind.status === "pass" &&
              !isCheckStale(lastCheckForKind, curFilesVersion)
            ) {
              continue;
            }

            const checkCallId = generateEventId();
            const risk: RiskLevel =
              checkTool.contract.riskOf?.({ kind }) ?? checkTool.contract.risk ?? "R2";

            const rawMode = input.getMode?.() ?? input.mode ?? session.getState().mode ?? "ask";
            const isTrusted = input.isTrusted ?? true;
            const effectiveMode: ApprovalMode = !isTrusted
              ? rawMode === "plan"
                ? "plan"
                : "ask"
              : rawMode;

            const allRules = [...(input.rules ?? []), ...(input.getRules?.() ?? [])];
            const activeRules = isTrusted
              ? allRules
              : allRules.filter(
                  (r) => r.effect !== "allow" || (r.scope !== "project" && r.scope !== "local"),
                );

            const policyEngine = deps.policyEngine ?? new PolicyEngine();
            const policyDecision = policyEngine.evaluate({
              tool: "run_check",
              args: { kind },
              risk,
              mode: effectiveMode,
              workspace: {
                root: input.projectRoot,
                trusted: true,
              },
              sandbox: input.sandbox,
              rules: activeRules,
            });

            if (policyDecision.effect === "deny") {
              // In plan mode or when denied by policy, skip silently per P04-T06
              continue;
            }

            if (policyDecision.effect === "ask") {
              if (input.onApprovalRequest) {
                const decision = await input.onApprovalRequest({
                  callId: checkCallId,
                  name: "run_check",
                  args: { kind },
                  risk,
                });
                if (decision.decision === "deny" || decision.decision === "edit") {
                  continue;
                }
              } else {
                continue;
              }
            }

            // Route through tool.proposed -> executor -> tool.completed/failed
            await emit({
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "tool.proposed",
              data: {
                callId: checkCallId,
                name: "run_check",
                args: { kind },
                risk,
              },
            });

            await emit({
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "tool.started",
              data: {
                callId: checkCallId,
                name: "run_check",
                args: { kind },
              },
            });

            let checkResult: {
              callId: string;
              name: string;
              ok: boolean;
              content: string;
              error?: string | undefined;
              code?: string | undefined;
              artifactId?: string | undefined;
            };

            try {
              const scheduledCall: ScheduledToolCall = {
                callId: checkCallId,
                name: "run_check",
                args: { kind },
                risk,
                concurrencySafe: false,
              };
              const results = await executor.executeAll(
                [scheduledCall],
                session,
                input.projectRoot,
                input.signal ?? new AbortController().signal,
                undefined,
                undefined,
                async (callId, stream, text) => {
                  await emit({
                    v: 1,
                    id: generateEventId(),
                    ts: new Date().toISOString(),
                    session: sessionId,
                    agent: "main",
                    type: "tool.output.delta",
                    data: {
                      callId,
                      stream,
                      outputDelta: text,
                    },
                  });
                },
              );
              checkResult = results[0] ?? {
                callId: checkCallId,
                name: "run_check",
                ok: false,
                content: "Check returned no results",
                error: "Check returned no results",
              };
            } catch (err: unknown) {
              const errMsg = err instanceof Error ? err.message : String(err);
              checkResult = {
                callId: checkCallId,
                name: "run_check",
                ok: false,
                content: errMsg,
                error: errMsg,
              };
            }

            if (checkResult.ok) {
              await emit({
                v: 1,
                id: generateEventId(),
                ts: new Date().toISOString(),
                session: sessionId,
                agent: "main",
                type: "tool.completed",
                data: {
                  callId: checkCallId,
                  name: "run_check",
                  content: checkResult.content,
                  ok: true,
                  artifactId: checkResult.artifactId,
                },
              });
            } else {
              await emit({
                v: 1,
                id: generateEventId(),
                ts: new Date().toISOString(),
                session: sessionId,
                agent: "main",
                type: "tool.failed",
                data: {
                  callId: checkCallId,
                  name: "run_check",
                  error: checkResult.error ?? checkResult.content,
                  code: checkResult.code ?? "CHECK_FAILED",
                },
              });
            }

            let parsedData: {
              status?: string;
              summary?: { failed?: number; errors?: number };
              failures?: Array<{ file?: string; line?: number; message: string }>;
            } | null = null;
            try {
              parsedData = JSON.parse(checkResult.content);
            } catch {
              // raw string content
            }

            if (parsedData?.status === "not_configured") {
              continue;
            }

            if (!checkResult.ok || (parsedData && parsedData.status !== "passed")) {
              failingCheck = {
                kind,
                summary: parsedData?.summary,
                failures: parsedData?.failures,
                message:
                  parsedData?.failures?.[0]?.message ?? checkResult.error ?? `${kind} failed`,
              };
              break;
            }
          }
        }

        if (failingCheck) {
          const maxFixAttempts = input.checks?.maxFixAttempts ?? 3;
          fixAttempts += 1;

          if (fixAttempts <= maxFixAttempts) {
            // Emit structured failure feedback as system-originated user turn
            const failureLines =
              (
                failingCheck.failures as
                  | Array<{ file?: string; line?: number; message: string }>
                  | undefined
              )
                ?.slice(0, 5)
                .map((f) => `  ${f.file ? `${f.file}:${f.line ?? 1} ` : ""}${f.message}`)
                .join("\n") ?? `  ${failingCheck.message}`;

            const feedbackText = `Verification failed (attempt ${fixAttempts}/${maxFixAttempts}).\n- ${failingCheck.kind}: FAILED\n${failureLines}\nFix the root cause; do not weaken or skip tests.`;
            const feedbackEvt: RylowEvent = {
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "user.message",
              data: { text: feedbackText },
            };
            await emit(feedbackEvt);

            const turnVerificationFailedEvt: RylowEvent = {
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "turn.completed",
              data: { turnId: `turn_${turn}`, status: "error" },
            };
            await emit(turnVerificationFailedEvt);

            turn += 1;
            continue; // Continue loop for self-correction
          }

          // Max fix attempts exhausted -> Stop with Blocked report (exit code 4)
          const agentFailedEvt: RylowEvent = {
            v: 1,
            id: generateEventId(),
            ts: new Date().toISOString(),
            session: sessionId,
            agent: "main",
            type: "agent.failed",
            data: {
              agentId: "main",
              error: `Verification failed after ${maxFixAttempts} attempts: ${failingCheck.kind} failed`,
            },
          };
          await emit(agentFailedEvt);

          const turnBlockedEvt: RylowEvent = {
            v: 1,
            id: generateEventId(),
            ts: new Date().toISOString(),
            session: sessionId,
            agent: "main",
            type: "turn.completed",
            data: { turnId: `turn_${turn}`, status: "error" },
          };
          await emit(turnBlockedEvt);
          await session.fsync();

          return {
            status: "blocked_checks",
            exitCode: 4,
            finalAnswer: `Verification failed (${failingCheck.kind}): ${failingCheck.message}`,
            turns: turn,
            events: collectedEvents,
          };
        }
      }

      // Verified or no checks required -> emit agent.completed success
      const agentCompletedEvt: RylowEvent = {
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "agent.completed",
        data: {
          agentId: "main",
          status: "success",
          summary: finalAnswer || "Task completed",
        },
      };
      await emit(agentCompletedEvt);

      const turnDoneEvt: RylowEvent = {
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "turn.completed",
        data: { turnId: `turn_${turn}`, status: "success" },
      };
      await emit(turnDoneEvt);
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
    const scheduledCalls: ScheduledToolCall[] = [];
    const resolvedCallIds = new Set<string>();
    let shouldStopPolicyDenied = false;
    let lastDenialError = "POLICY_DENIED: Tool execution blocked by policy.";
    let isBlockedByGuard = false;

    const resolvePendingAsCancelled = async (reason: string): Promise<void> => {
      for (const pending of toolCallBlocks) {
        if (resolvedCallIds.has(pending.id)) continue;
        resolvedCallIds.add(pending.id);
        await emit({
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "tool.cancelled",
          data: {
            callId: pending.id,
            name: pending.name,
            partialOutput: reason,
          },
        });
      }
    };

    const resolvePendingAsInterrupted = async (reason: string): Promise<void> => {
      for (const pending of toolCallBlocks) {
        if (resolvedCallIds.has(pending.id)) continue;
        resolvedCallIds.add(pending.id);
        await emit({
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "tool.failed",
          data: {
            callId: pending.id,
            name: pending.name,
            error: reason,
            code: ErrorCode.TOOL_INTERRUPTED,
          },
        });
      }
    };

    try {
      for (const call of toolCallBlocks) {
        const reg = deps.toolRegistry.get(call.name);
        const risk: RiskLevel = reg?.contract.riskOf?.(call.args) ?? reg?.contract.risk ?? "R1";
        const concurrencySafe = reg?.contract.concurrencySafe ?? false;

        // P5: Emit tool.proposed
        const proposedEvt: RylowEvent = {
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "tool.proposed",
          data: {
            callId: call.id,
            name: call.name,
            args: (call.args as Record<string, unknown>) ?? {},
            risk,
          },
        };
        await emit(proposedEvt);

        if (shouldStopPolicyDenied) {
          resolvedCallIds.add(call.id);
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
              error: "TOOL_INTERRUPTED: Stopped after consecutive policy denials.",
              code: ErrorCode.TOOL_INTERRUPTED,
            },
          });
          continue;
        }

        if (input.signal?.aborted) {
          await resolvePendingAsCancelled("Tool execution cancelled");
          await emit({
            v: 1,
            id: generateEventId(),
            ts: new Date().toISOString(),
            session: sessionId,
            agent: "main",
            type: "turn.completed",
            data: { turnId: `turn_${turn}`, status: "cancelled" },
          });
          await session.fsync();
          return {
            status: "cancelled",
            exitCode: 130,
            turns: turn,
            events: collectedEvents,
          };
        }

        // Policy evaluation
        const policyEngine = deps.policyEngine ?? new PolicyEngine();
        const rawMode = input.getMode?.() ?? input.mode ?? session.getState().mode ?? "ask";
        const isTrusted = input.isTrusted ?? true;
        const effectiveMode: ApprovalMode = !isTrusted
          ? rawMode === "plan"
            ? "plan"
            : "ask"
          : rawMode;

        const allRules = [...(input.rules ?? []), ...(input.getRules?.() ?? [])];
        const activeRules = isTrusted
          ? allRules
          : allRules.filter(
              (r) => r.effect !== "allow" || (r.scope !== "project" && r.scope !== "local"),
            );

        const policyDecision = policyEngine.evaluate({
          tool: call.name,
          args: call.args,
          risk,
          mode: effectiveMode,
          workspace: {
            root: input.projectRoot,
            trusted: true,
          },
          sandbox: input.sandbox,
          rules: activeRules,
        });

        if (policyDecision.effect === "deny") {
          consecutiveDenials += 1;
          const denyCode = policyDecision.code ?? "POLICY_DENIED";
          const hint =
            effectiveMode === "plan" && denyCode === "POLICY_DENIED"
              ? "You are in plan mode: produce a plan instead of editing."
              : policyDecision.reason;
          const errorMsg = `${denyCode}: "${call.name}" is not allowed in ${effectiveMode} mode. ${hint}`;
          const deniedEvt: RylowEvent = {
            v: 1,
            id: generateEventId(),
            ts: new Date().toISOString(),
            session: sessionId,
            agent: "main",
            type: "tool.failed",
            data: {
              callId: call.id,
              name: call.name,
              error: errorMsg,
              code: denyCode,
            },
          };
          resolvedCallIds.add(call.id);
          await emit(deniedEvt);
          lastDenialError = errorMsg;
          if (consecutiveDenials >= 3) {
            shouldStopPolicyDenied = true;
          }
          continue;
        }

        if (policyDecision.effect === "ask" && !input.onApprovalRequest) {
          const deniedEvt: RylowEvent = {
            v: 1,
            id: generateEventId(),
            ts: new Date().toISOString(),
            session: sessionId,
            agent: "main",
            type: "tool.failed",
            data: {
              callId: call.id,
              name: call.name,
              error: "NEEDS_APPROVAL: no approval handler; run in a mode that allows this action",
              code: "NEEDS_APPROVAL",
            },
          };
          resolvedCallIds.add(call.id);
          await emit(deniedEvt);
          continue;
        }

        // Check approval request if baseline is "ask" and handler provided
        if (policyDecision.effect === "ask" && input.onApprovalRequest) {
          const approvalReqEvt: RylowEvent = {
            v: 1,
            id: generateEventId(),
            ts: new Date().toISOString(),
            session: sessionId,
            agent: "main",
            type: "tool.approval.requested",
            data: {
              callId: call.id,
              name: call.name,
              args: (call.args as Record<string, unknown>) ?? {},
              risk,
              promptOptions: ["approve_once", "deny"],
            },
          };
          await emit(approvalReqEvt);

          const decision = await input.onApprovalRequest({
            callId: call.id,
            name: call.name,
            args: (call.args as Record<string, unknown>) ?? {},
            risk,
          });

          const approvalResolvedEvt: RylowEvent = {
            v: 1,
            id: generateEventId(),
            ts: new Date().toISOString(),
            session: sessionId,
            agent: "main",
            type: "tool.approval.resolved",
            data: {
              callId: call.id,
              decision: decision.decision,
              reason: decision.reason,
            },
          };
          await emit(approvalResolvedEvt);

          if (input.signal?.aborted) {
            await resolvePendingAsCancelled("Tool execution cancelled");
            await emit({
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "turn.completed",
              data: { turnId: `turn_${turn}`, status: "cancelled" },
            });
            await session.fsync();
            return {
              status: "cancelled",
              exitCode: 130,
              turns: turn,
              events: collectedEvents,
            };
          }

          if (decision.decision === "deny" || decision.decision === "edit") {
            const errorMsg =
              decision.decision === "edit"
                ? "User chose to edit this action instead. Ask the user what they want changed."
                : `POLICY_DENIED: ${decision.reason ?? "Denied by user"}`;
            const deniedEvt: RylowEvent = {
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "tool.failed",
              data: {
                callId: call.id,
                name: call.name,
                error: errorMsg,
                code: "POLICY_DENIED",
              },
            };
            resolvedCallIds.add(call.id);
            await emit(deniedEvt);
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

      if (shouldStopPolicyDenied) {
        await resolvePendingAsCancelled("Tool execution stopped after consecutive policy denials");

        await emit({
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "agent.failed",
          data: {
            agentId: "main",
            error: lastDenialError,
          },
        });

        await emit({
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "turn.completed",
          data: { turnId: `turn_${turn}`, status: "error" },
        });
        await session.fsync();

        return {
          status: "policy_denied",
          exitCode: 6,
          finalAnswer: lastDenialError,
          turns: turn,
          events: collectedEvents,
        };
      }

      // Checkpoint before executing mutating (R1+) tool calls
      const hasMutatingCalls = scheduledCalls.some((c) => c.risk !== "R0");
      if (hasMutatingCalls && deps.checkpointManager) {
        try {
          const cp = await deps.checkpointManager.createCheckpoint({
            reason: "pre-write",
            description: `Pre-write snapshot before turn ${turn}`,
          });
          const cpEvt: RylowEvent = {
            v: 1,
            id: generateEventId(),
            ts: new Date().toISOString(),
            session: sessionId,
            agent: "main",
            type: "checkpoint.created",
            data: {
              checkpointId: cp.id,
              gitCommitSha: cp.gitCommitSha,
              description: cp.description,
            },
          };
          await emit(cpEvt);
        } catch (err: unknown) {
          const errMsg = err instanceof Error ? err.message : String(err);
          const cpWarnEvt: RylowEvent = {
            v: 1,
            id: generateEventId(),
            ts: new Date().toISOString(),
            session: sessionId,
            agent: "main",
            type: "error.raised",
            data: {
              error: {
                code: "CHECKPOINT_FAILED",
                class: "store",
                retryable: false,
                userMessage: `Checkpoint failed — /undo will not cover this change: ${errMsg}`,
                audience: "user",
              },
            },
          };
          await emit(cpWarnEvt);
        }
      }

      // P6: Execute tools with scheduling
      const guardNotices: string[] = [];
      await executor.executeAll(
        scheduledCalls,
        session,
        input.projectRoot,
        input.signal ?? new AbortController().signal,
        async (startCall) => {
          const startEvt: RylowEvent = {
            v: 1,
            id: generateEventId(),
            ts: new Date().toISOString(),
            session: sessionId,
            agent: "main",
            type: "tool.started",
            data: {
              callId: startCall.callId,
              name: startCall.name,
              args: (startCall.args as Record<string, unknown>) ?? {},
            },
          };
          await emit(startEvt);
        },
        async (result) => {
          resolvedCallIds.add(result.callId);
          if (result.ok) {
            consecutiveDenials = 0;
          }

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
            guardNotices.push(guardCheck.systemNotice);
          }
          if (guardCheck.blocked) {
            isBlockedByGuard = true;
          }

          if (result.cancelled) {
            const cancelEvt: RylowEvent = {
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "tool.cancelled",
              data: {
                callId: result.callId,
                name: result.name,
                partialOutput: result.content,
              },
            };
            await emit(cancelEvt);
          } else if (result.ok) {
            const completedEvt: RylowEvent = {
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "tool.completed",
              data: {
                callId: result.callId,
                name: result.name,
                content: result.content,
                ok: true,
                artifactId: result.artifactId,
              },
            };
            await emit(completedEvt);
          } else {
            const failedEvt: RylowEvent = {
              v: 1,
              id: generateEventId(),
              ts: new Date().toISOString(),
              session: sessionId,
              agent: "main",
              type: "tool.failed",
              data: {
                callId: result.callId,
                name: result.name,
                error: result.error ?? result.content,
                code: result.code,
              },
            };
            await emit(failedEvt);
          }
        },
        async (callId, stream, text) => {
          const outputEvt: RylowEvent = {
            v: 1,
            id: generateEventId(),
            ts: new Date().toISOString(),
            session: sessionId,
            agent: "main",
            type: "tool.output.delta",
            data: {
              callId,
              stream,
              outputDelta: text,
            },
          };
          await emit(outputEvt);
        },
      );

      if (guardNotices.length > 0) {
        const noticeEvt: RylowEvent = {
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "user.message",
          data: { text: guardNotices.join("\n\n") },
        };
        await emit(noticeEvt);
      }

      if (input.signal?.aborted) {
        await resolvePendingAsCancelled("Tool execution cancelled");
        await emit({
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "turn.completed",
          data: { turnId: `turn_${turn}`, status: "cancelled" },
        });
        await session.fsync();
        return {
          status: "cancelled",
          exitCode: 130,
          turns: turn,
          events: collectedEvents,
        };
      }
    } catch (err: unknown) {
      if (input.signal?.aborted) {
        await resolvePendingAsCancelled("Tool execution cancelled");
        await emit({
          v: 1,
          id: generateEventId(),
          ts: new Date().toISOString(),
          session: sessionId,
          agent: "main",
          type: "turn.completed",
          data: { turnId: `turn_${turn}`, status: "cancelled" },
        });
        await session.fsync();
        return {
          status: "cancelled",
          exitCode: 130,
          turns: turn,
          events: collectedEvents,
        };
      }

      const errorMsg = err instanceof Error ? err.message : String(err);
      await resolvePendingAsInterrupted(`TOOL_INTERRUPTED: ${errorMsg}`);
      await emit({
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "error.raised",
        data: {
          error: {
            code: ErrorCode.INTERNAL_UNHANDLED,
            class: "tool",
            userMessage: errorMsg,
            retryable: false,
            audience: "user",
          },
        },
      });
      await emit({
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "turn.completed",
        data: { turnId: `turn_${turn}`, status: "error" },
      });
      await session.fsync();
      return {
        status: "error",
        exitCode: 1,
        turns: turn,
        events: collectedEvents,
      };
    }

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

  // Turn budget reached
  const noticeText = `Reached the turn limit (${maxTurns}). Say "continue" to keep going.`;
  const assistantNoticeEvt: RylowEvent = {
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session: sessionId,
    agent: "main",
    type: "assistant.message",
    data: {
      content: [{ type: "text", text: noticeText }],
    },
  };
  await emit(assistantNoticeEvt);
  await session.fsync();

  return {
    status: "needs_input",
    exitCode: 0,
    finalAnswer: noticeText,
    turns: maxTurns,
    events: collectedEvents,
  };
}
