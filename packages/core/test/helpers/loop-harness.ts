import type { ModelClient, NormalizedRequest, StopReason, StreamEvent } from "@rylow/ai";
import { validateToolPairIntegrity } from "@rylow/ai";
import { type ContentBlock, defineToolContract, type RiskLevel } from "@rylow/protocol";
import { z } from "zod";
import type { SessionStore } from "../../src/session/store.js";
import type { ToolRegistry } from "../../src/tools/registry.js";

export interface ScriptedTurn {
  text?: string;
  toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
  stopReason?: StopReason;
  costUsd?: number;
  /** Delay before the stream ends, in ms (honors the abort signal). */
  delayMs?: number;
}

/**
 * Deterministic model client for loop tests: replays one scripted turn per
 * request, records every request it receives, and falls back to a plain final
 * answer once the script runs out.
 */
export class ScriptedClient implements ModelClient {
  readonly requests: NormalizedRequest[] = [];
  private index = 0;

  constructor(private readonly turns: ScriptedTurn[]) {}

  async *stream(req: NormalizedRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    this.requests.push(req);
    const turn = this.turns[this.index] ?? { text: "Done." };
    this.index += 1;

    yield { type: "start", model: req.model.id };
    if (turn.delayMs) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, turn.delayMs);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        });
      });
    }
    if (turn.text) yield { type: "text.delta", text: turn.text };

    const content: ContentBlock[] = [];
    if (turn.text) content.push({ type: "text", text: turn.text });
    for (const tc of turn.toolCalls ?? []) {
      content.push({ type: "tool_call", id: tc.id, name: tc.name, args: tc.args });
    }
    yield {
      type: "usage",
      usage: { inputTokens: 10, outputTokens: 5, costUsd: turn.costUsd },
    };
    yield {
      type: "end",
      stopReason: turn.stopReason ?? (turn.toolCalls?.length ? "tool_use" : "end_turn"),
      message: { role: "assistant", content },
    };
  }
}

/** Registers a fake tool with the given risk that returns `result` (after `delayMs`). */
export function registerFakeTool(
  registry: ToolRegistry,
  name: string,
  risk: RiskLevel,
  options: {
    concurrencySafe?: boolean;
    delayMs?: () => number;
    onExecute?: (input: Record<string, unknown>) => void;
    result?: (input: Record<string, unknown>) => unknown;
  } = {},
): void {
  registry.register({
    contract: defineToolContract({
      name,
      description: `Fake ${name}`,
      inputSchema: z.record(z.string(), z.unknown()),
      outputSchema: z.unknown(),
      risk,
      concurrencySafe: options.concurrencySafe ?? risk === "R0",
    }),
    execute: async (input) => {
      const args = input as Record<string, unknown>;
      options.onExecute?.(args);
      const delay = options.delayMs?.() ?? 0;
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      return { ok: true, data: options.result?.(args) ?? `${name} ok` };
    },
  });
}

/** Asserts the session's folded history pairs every tool_call with exactly one tool_result. */
export function toolPairErrors(session: SessionStore): string[] {
  return validateToolPairIntegrity(session.getState().messages).errors;
}
