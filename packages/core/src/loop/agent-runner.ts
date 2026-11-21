import type { ModelInfo, NormalizedRequest } from "@rylow/ai";
import {
  type ContentBlock,
  ErrorCode,
  generateEventId,
  type RiskLevel,
  type RylowEvent,
  type ToolCallBlock,
} from "@rylow/protocol";
import { SessionStore } from "../session/store.js";
import { type ScheduledToolCall, ToolExecutor } from "../tools/executor.js";
import { DoomLoopGuard } from "./guards.js";
import type { RunInput, RunnerDeps, RunOutcome } from "./types.js";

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
  const maxTurns = input.maxTurns ?? 50;
  const executor = new ToolExecutor(deps.toolRegistry);
  const guard = new DoomLoopGuard();
  const collectedEvents: RylowEvent[] = [];

  const emit = async (event: RylowEvent, persist = true) => {
    collectedEvents.push(event);
    if (persist) {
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
  let finalAnswer: string | undefined;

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
    const modelName = state.model.main || "default";

    const modelInfo: ModelInfo = {
      id: modelName,
      name: modelName,
      provider: "openai",
      family: "openai-chat",
      contextWindow: 128000,
      maxOutput: 4096,
      caps: { tools: true, parallelTools: true, reasoning: false },
    };

    const toolSpecs = deps.toolRegistry.toToolSpecs();

    const normalizedReq: NormalizedRequest = {
      model: modelInfo,
      system: [
        {
          text:
            input.systemPrompt ?? "You are Rylow, an expert autonomous terminal AI coding agent.",
        },
      ],
      messages: state.messages,
      tools: toolSpecs,
      toolChoice: toolSpecs.length > 0 ? "auto" : "none",
      maxOutputTokens: 4096,
      metadata: {
        sessionId,
        agentId: "main",
        role: "main",
      },
    };

    let assistantContent: ContentBlock[] = [];
    let stopReason = "end_turn";

    try {
      const stream = deps.modelClient.stream(normalizedReq, input.signal);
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
        } else if (streamEvt.type === "end") {
          assistantContent = streamEvt.message.content;
          stopReason = streamEvt.stopReason;
        }
      }
    } catch (err: unknown) {
      if (input.signal?.aborted) {
        return {
          status: "cancelled",
          exitCode: 130,
          turns: turn,
          events: collectedEvents,
        };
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
            code: ErrorCode.INTERNAL_UNHANDLED,
            class: "internal",
            userMessage: (err as Error).message || "Model execution error",
            retryable: false,
            audience: "user",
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

    // P8 / P9: Final answer (no tool calls)
    if (toolCallBlocks.length === 0 || stopReason === "end_turn") {
      finalAnswer = assistantContent
        .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n");

      if (toolCallBlocks.length === 0) {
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
    }

    // P5 / P6: Tool execution phase
    const scheduledCalls: ScheduledToolCall[] = [];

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

      // Check approval request if handler provided and risk >= R1
      if (input.onApprovalRequest && risk !== "R0") {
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

        if (decision.decision === "deny") {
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
              error: `POLICY_DENIED: ${decision.reason ?? "Denied by user"}`,
              code: "POLICY_DENIED",
            },
          };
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
      } catch {
        // Continue if checkpoint fails in non-strict environments
      }
    }

    let isBlockedByGuard = false;

    // P6: Execute tools with scheduling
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
        // P7: Record & guard
        const guardCheck = guard.recordCall(
          result.name,
          scheduledCalls.find((c) => c.callId === result.callId)?.args,
          result.ok,
        );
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
    );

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

  // Turn budget exceeded
  const budgetEvt: RylowEvent = {
    v: 1,
    id: generateEventId(),
    ts: new Date().toISOString(),
    session: sessionId,
    agent: "main",
    type: "budget.exceeded",
    data: {
      metric: "turns",
      used: maxTurns,
      limit: maxTurns,
    },
  };
  await emit(budgetEvt);
  await session.fsync();

  return {
    status: "budget_exceeded",
    exitCode: 5,
    turns: maxTurns,
    events: collectedEvents,
  };
}
