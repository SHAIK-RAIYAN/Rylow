import type { ModelClient, NormalizedRequest, StopReason, StreamEvent, Usage } from "@rylow/ai";
import {
  type ContentBlock,
  createRylowError,
  ErrorCode,
  type Message,
  type TextBlock,
  type ToolResultBlock,
} from "@rylow/protocol";
import { createDeterministicIdGenerator } from "../ids.js";
import type {
  ExpectedRequest,
  MockProviderOptions,
  ScriptedResponse,
  ScriptedScenario,
} from "./types.js";

/**
 * Validates expectations against the incoming NormalizedRequest
 */
function validateExpectation(
  expect: ExpectedRequest,
  req: NormalizedRequest,
  turnIndex: number,
): void {
  // 1. Check lastUserMessageContains
  const expectedUserText = expect.lastUserMessageContains ?? expect.lastUser?.contains;
  if (expectedUserText !== undefined) {
    const userMessages = req.messages.filter((m) => m.role === "user");
    const lastUser = userMessages[userMessages.length - 1];
    if (!lastUser) {
      throw new Error(
        `Scenario expectation failed at turn ${turnIndex}: expected user message containing "${expectedUserText}", but found no user messages.`,
      );
    }
    const userText = lastUser.content
      .filter((b: ContentBlock): b is TextBlock => b.type === "text")
      .map((b: TextBlock) => b.text)
      .join(" ");

    if (!userText.includes(expectedUserText)) {
      throw new Error(
        `Scenario expectation failed at turn ${turnIndex}: user message does not contain "${expectedUserText}".\nActual: "${userText}"`,
      );
    }
  }

  // 2. Check toolsOffered
  if (expect.toolsOffered && expect.toolsOffered.length > 0) {
    const offeredToolNames = new Set(req.tools.map((t) => t.name));
    const missing = expect.toolsOffered.filter((n) => !offeredToolNames.has(n));
    if (missing.length > 0) {
      throw new Error(
        `Scenario expectation failed at turn ${turnIndex}: missing offered tools [${missing.join(
          ", ",
        )}]. Offered: [${Array.from(offeredToolNames).join(", ")}]`,
      );
    }
  }

  // 3. Check lastToolResult
  if (expect.lastToolResult) {
    const { ok, contains, contentMatches } = expect.lastToolResult;
    const expectedMatchText = contains ?? contentMatches;

    // Find the last tool_result content block across messages
    let foundResult: ToolResultBlock | undefined;
    for (let i = req.messages.length - 1; i >= 0; i--) {
      const msg = req.messages[i];
      if (!msg) continue;
      for (let j = msg.content.length - 1; j >= 0; j--) {
        const block = msg.content[j];
        if (block?.type === "tool_result") {
          foundResult = block;
          break;
        }
      }
      if (foundResult) break;
    }

    if (!foundResult) {
      throw new Error(
        `Scenario expectation failed at turn ${turnIndex}: expected lastToolResult but no tool_result block was found in history.`,
      );
    }

    if (ok !== undefined && foundResult.ok !== ok) {
      throw new Error(
        `Scenario expectation failed at turn ${turnIndex}: expected lastToolResult.ok = ${ok}, got ${foundResult.ok}`,
      );
    }

    if (expectedMatchText !== undefined) {
      let resultText = "";
      if (typeof foundResult.content === "string") {
        resultText = foundResult.content;
      } else if (Array.isArray(foundResult.content)) {
        resultText = foundResult.content
          .filter((b): b is TextBlock => b.type === "text")
          .map((b: TextBlock) => b.text)
          .join(" ");
      }

      if (!resultText.includes(expectedMatchText)) {
        throw new Error(
          `Scenario expectation failed at turn ${turnIndex}: tool_result content does not contain "${expectedMatchText}".\nActual: "${resultText}"`,
        );
      }
    }
  }
}

/**
 * Creates a scripted ModelClient that replays a ScriptedScenario in strict mode
 */
export function createScriptedModelClient(
  scenario: ScriptedScenario,
  options: MockProviderOptions = {},
): ModelClient {
  const seed = options.seed ?? scenario.seed ?? 42;
  const idGen = createDeterministicIdGenerator(seed);
  let turnCount = 0;
  // Faults fail a request without using up a scripted answer, so a retry gets the
  // answer the failed request was meant for.
  let scriptIndex = 0;

  return {
    async *stream(req: NormalizedRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      if (signal?.aborted) {
        throw createRylowError({
          code: ErrorCode.CANCELLED,
          class: "agent",
          userMessage: "Stream aborted by caller",
        });
      }

      turnCount++;
      const currentTurn = turnCount;

      options.onTurn?.(currentTurn, req);

      // 1. Check for fault injection at this turn
      const fault = scenario.faults?.find((f) => f.atTurn === currentTurn || f.at === currentTurn);

      if (fault) {
        const kind =
          fault.kind ??
          (fault.error?.status === 429
            ? "http429"
            : fault.error?.status === 401
              ? "http401"
              : fault.error?.status === 400
                ? "http400"
                : fault.error?.status !== undefined && fault.error.status >= 500
                  ? "http500"
                  : undefined);
        if (kind === undefined) {
          throw new Error(
            `Scenario fault at turn ${currentTurn} has no kind and no known error.status.`,
          );
        }
        if (kind === "http429") {
          const retryAfterMs = fault.retryAfterMs ?? fault.error?.retryAfterMs ?? 1000;
          throw createRylowError({
            code: ErrorCode.PROVIDER_RETRYABLE,
            class: "provider",
            retryable: true,
            userMessage: fault.error?.message ?? "Rate limit exceeded (HTTP 429)",
            cause: {
              status: 429,
              message: `retryAfterMs: ${retryAfterMs}`,
            },
            detail: JSON.stringify({ status: 429, retryAfterMs }),
          });
        }

        if (kind === "http500") {
          throw createRylowError({
            code: ErrorCode.PROVIDER_RETRYABLE,
            class: "provider",
            retryable: true,
            userMessage: fault.error?.message ?? "Internal server error (HTTP 500)",
            cause: {
              status: 500,
              message: "Internal server error",
            },
          });
        }

        if (kind === "http401") {
          throw createRylowError({
            code: ErrorCode.AUTH_KEY_INVALID,
            class: "auth",
            retryable: false,
            userMessage: fault.error?.message ?? "Unauthorized: invalid API key (HTTP 401)",
            cause: {
              status: 401,
              message: "Unauthorized",
            },
          });
        }

        if (kind === "http400") {
          throw createRylowError({
            code: ErrorCode.PROVIDER_REQUEST,
            class: "provider",
            retryable: false,
            userMessage: fault.error?.message ?? "Bad request (HTTP 400)",
            cause: {
              status: 400,
              message: "Bad request",
            },
          });
        }

        if (kind === "contextOverflow") {
          throw createRylowError({
            code: ErrorCode.CONTEXT_OVERFLOW,
            class: "context",
            retryable: false,
            userMessage: fault.error?.message ?? "Context length exceeded",
          });
        }

        if (kind === "emptyResponse") {
          yield { type: "start", model: req.model.id, requestId: idGen.nextId("req") };
          yield {
            type: "end",
            stopReason: "end_turn",
            message: { id: idGen.nextEventId(), role: "assistant", content: [] },
          };
          return;
        }

        if (kind === "disconnectMidStream") {
          yield { type: "start", model: req.model.id, requestId: idGen.nextId("req") };
          const afterEvents = fault.afterEvents ?? 1;
          if (afterEvents > 1) {
            yield { type: "text.delta", text: "Starting response before drop..." };
          }
          throw createRylowError({
            code: ErrorCode.PROVIDER_STREAM_PARSE,
            class: "provider",
            retryable: true,
            userMessage: "Stream disconnected unexpectedly",
          });
        }

        if (kind === "malformedToolArgs") {
          yield { type: "start", model: req.model.id, requestId: idGen.nextId("req") };
          const callId = idGen.nextId("call");
          yield { type: "tool_call.start", index: 0, id: callId, name: "read_file" };
          yield { type: "tool_call.args.delta", index: 0, json: "{ invalid_json" };
          yield {
            type: "tool_call.end",
            index: 0,
            args: null,
            argsRaw: "{ invalid_json",
            valid: false,
          };
          yield {
            type: "usage",
            usage: { inputTokens: 10, outputTokens: 5 },
          };
          yield {
            type: "end",
            stopReason: "tool_use",
            message: {
              id: idGen.nextEventId(),
              role: "assistant",
              content: [
                {
                  type: "tool_call",
                  id: callId,
                  name: "read_file",
                  args: {},
                },
              ],
            },
          };
          return;
        }
      }

      // 2. Resolve turn script
      const turns = scenario.turns ?? scenario.steps ?? [];
      const turnScript = turns[scriptIndex];
      scriptIndex++;

      // Script exhausted
      if (!turnScript) {
        yield { type: "start", model: req.model.id, requestId: idGen.nextId("req") };
        yield { type: "text.delta", text: "[mock: script exhausted]" };
        yield {
          type: "usage",
          usage: { inputTokens: 50, outputTokens: 10 },
        };
        yield {
          type: "end",
          stopReason: "end_turn",
          message: {
            id: idGen.nextEventId(),
            role: "assistant",
            content: [{ type: "text", text: "[mock: script exhausted]" }],
          },
        };
        return;
      }

      // 3. Check expectations
      if (turnScript.expect) {
        validateExpectation(turnScript.expect, req, currentTurn);
      }

      // 4. Generate responses
      const responses: ScriptedResponse[] = Array.isArray(turnScript.respond)
        ? turnScript.respond
        : turnScript.respond
          ? [turnScript.respond]
          : [{ text: "" }];

      yield { type: "start", model: req.model.id, requestId: idGen.nextId("req") };

      const messageContent: ContentBlock[] = [];
      let stopReasonOverride: StopReason | undefined;
      let totalInputTokens = scenario.usage?.perTurn?.input ?? 100;
      let totalOutputTokens = scenario.usage?.perTurn?.output ?? 20;

      let toolCallIndex = 0;

      for (const resp of responses) {
        if (resp.stopReason) {
          stopReasonOverride = resp.stopReason;
        }
        if (resp.usage) {
          if (resp.usage.input !== undefined) totalInputTokens = resp.usage.input;
          if (resp.usage.output !== undefined) totalOutputTokens = resp.usage.output;
        }

        // Reasoning
        if (resp.reasoning) {
          yield { type: "reasoning.delta", text: resp.reasoning };
          const reasoningBlock: Extract<ContentBlock, { type: "reasoning" }> = {
            type: "reasoning",
            provider: req.model.provider,
            model: req.model.id,
            text: resp.reasoning,
            opaque: resp.reasoning,
          };
          yield { type: "reasoning.done", block: reasoningBlock };
          messageContent.push(reasoningBlock);
        }

        // Text
        if (resp.text) {
          yield { type: "text.delta", text: resp.text };
          messageContent.push({ type: "text", text: resp.text });
        }

        // Tool calls
        if (resp.toolCalls && resp.toolCalls.length > 0) {
          for (const call of resp.toolCalls) {
            const callId = call.id ?? idGen.nextId("call");
            const rawJson = call.rawJson ?? JSON.stringify(call.args);
            const valid = call.valid !== false;

            yield {
              type: "tool_call.start",
              index: toolCallIndex,
              id: callId,
              name: call.name,
            };
            yield {
              type: "tool_call.args.delta",
              index: toolCallIndex,
              json: rawJson,
            };
            yield {
              type: "tool_call.end",
              index: toolCallIndex,
              args: valid ? call.args : null,
              argsRaw: rawJson,
              valid,
            };

            messageContent.push({
              type: "tool_call",
              id: callId,
              name: call.name,
              args: valid ? call.args : {},
            });

            toolCallIndex++;
          }
        }
      }

      const finalStopReason: StopReason =
        stopReasonOverride ?? (toolCallIndex > 0 ? "tool_use" : "end_turn");

      const usage: Usage = {
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
      };

      yield { type: "usage", usage };

      const assistantMessage: Message = {
        id: idGen.nextEventId(),
        role: "assistant",
        content: messageContent,
      };

      yield {
        type: "end",
        stopReason: finalStopReason,
        message: assistantMessage,
      };
    },

    async countTokens(req: NormalizedRequest): Promise<number> {
      let totalChars = 0;
      for (const s of req.system) totalChars += s.text.length;
      for (const m of req.messages) {
        for (const b of m.content) {
          if (b.type === "text") totalChars += b.text.length;
          else if (b.type === "tool_call")
            totalChars += b.name.length + JSON.stringify(b.args).length;
          else if (b.type === "tool_result") {
            totalChars +=
              typeof b.content === "string" ? b.content.length : JSON.stringify(b.content).length;
          }
        }
      }
      for (const t of req.tools) totalChars += JSON.stringify(t).length;
      return Math.max(1, Math.ceil(totalChars / 4));
    },
  };
}
