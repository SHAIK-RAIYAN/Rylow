import { EventEmitter } from "node:events";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { validateToolPairIntegrity } from "@rylow/ai";
import type { SessionStore } from "@rylow/core";
import type { ContentBlock } from "@rylow/protocol";

/** Minimal stdin/stdout pair for driving InteractiveApp in tests. */
export function createMockIo(cols = 80, rows = 24) {
  let stdoutData = "";
  const stdin = new EventEmitter();
  const io = {
    stdin: stdin as unknown as NodeJS.ReadableStream,
    stdout: {
      write: (data: string) => {
        stdoutData += data;
        return true;
      },
      columns: cols,
      rows,
    },
    env: { RYLOW_TEST_TTY: "1", NO_COLOR: "1" },
  };
  return { io, stdin, getOutput: () => stdoutData };
}

export interface ScriptedTurn {
  text?: string;
  toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
  /** Delay inside the stream, in ms; rejects when the request is aborted. */
  delayMs?: number;
}

/**
 * Scripted model client: one scripted turn per request, then a plain final
 * answer. Tracks how many streams are active at once.
 */
export class ScriptedClient implements ModelClient {
  readonly requests: NormalizedRequest[] = [];
  active = 0;
  maxActive = 0;
  private index = 0;

  constructor(private readonly turns: ScriptedTurn[]) {}

  async *stream(req: NormalizedRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    this.requests.push(req);
    const turn = this.turns[this.index] ?? { text: "Done." };
    this.index += 1;
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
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
      yield { type: "usage", usage: { inputTokens: 10, outputTokens: 5 } };
      yield {
        type: "end",
        stopReason: turn.toolCalls?.length ? "tool_use" : "end_turn",
        message: { role: "assistant", content },
      };
    } finally {
      this.active -= 1;
    }
  }
}

/** Errors from the provider-facing tool-pair invariant check (empty when valid). */
export function toolPairErrors(session: SessionStore): string[] {
  return validateToolPairIntegrity(session.getState().messages).errors;
}
