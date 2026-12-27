import fs from "node:fs";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import { createRylowError, ErrorCode } from "@rylow/protocol";
import { keyOfRequest, parseTrace, restoreEvent, type TraceFile, type TraceKey } from "./format.js";

export interface ReplayOptions {
  /** The workspace root of this run; replaces <ROOT> in the recorded events. */
  root: string;
  /** Extra roots whose paths appear in the request (default: only `root`). */
  roots?: string[] | undefined;
  /** Also require identical tool output text, not only the same shape. */
  strict?: boolean | undefined;
}

export interface ReplayClient extends ModelClient {
  /** Mismatches seen so far, each a readable diff. */
  drift(): string[];
  /** Turns served. */
  turns(): number;
}

export function loadTrace(file: string): TraceFile {
  return parseTrace(fs.readFileSync(file, "utf-8"));
}

function describeDrift(
  turn: number,
  want: TraceKey,
  got: Omit<TraceKey, "calls">,
  offered: string[],
  strict: boolean,
): string | undefined {
  const lines: string[] = [];
  if (want.prompt !== got.prompt) {
    lines.push(`  task prompt changed (recorded ${want.prompt}, now ${got.prompt})`);
  }
  if (want.resultsOk.join() !== got.resultsOk.join()) {
    lines.push(
      `  tool results differ: recorded ok=[${want.resultsOk.join(",")}], now ok=[${got.resultsOk.join(",")}]`,
    );
  }
  const missing = want.calls.filter((c) => !offered.includes(c));
  if (missing.length > 0) lines.push(`  tools no longer offered: ${missing.join(", ")}`);
  if (strict && want.messages !== got.messages) {
    lines.push(`  message history changed (recorded ${want.messages}, now ${got.messages})`);
  }
  return lines.length > 0
    ? `Replay drift at turn ${turn}:\n${lines.join("\n")}\nRe-record the trace if the change is intended.`
    : undefined;
}

/**
 * Deterministic model client that serves a golden trace: turn N of the run gets
 * recorded turn N, after checking the request still has the recorded shape.
 * A mismatch or an extra turn fails with a readable diff instead of a wrong answer.
 */
export function createReplayModelClient(trace: TraceFile, options: ReplayOptions): ReplayClient {
  const roots = options.roots ?? [options.root];
  const drifts: string[] = [];
  let served = 0;

  const failure = (message: string) => {
    drifts.push(message);
    return createRylowError({
      code: ErrorCode.PROVIDER_REQUEST,
      class: "provider",
      retryable: false,
      userMessage: message,
    });
  };

  return {
    drift: () => [...drifts],
    turns: () => served,
    async *stream(req: NormalizedRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      if (signal?.aborted) {
        throw createRylowError({
          code: ErrorCode.CANCELLED,
          class: "agent",
          userMessage: "Stream aborted by caller",
        });
      }
      const index = served;
      const recorded = trace.turns[index];
      if (!recorded) {
        throw failure(
          `Replay drift: the run asked for turn ${index + 1} but the trace has ${trace.turns.length}.`,
        );
      }
      served++;
      const message = describeDrift(
        index + 1,
        recorded.key,
        keyOfRequest(req, roots),
        req.tools.map((t) => t.name),
        options.strict === true,
      );
      if (message) throw failure(message);
      if (recorded.error) {
        throw createRylowError({
          code: ErrorCode.PROVIDER_REQUEST,
          class: "provider",
          retryable: false,
          userMessage: recorded.error.message,
        });
      }
      for (const event of recorded.events) {
        yield restoreEvent(event, options.root);
      }
    },
    async countTokens(req: NormalizedRequest): Promise<number> {
      let chars = 0;
      for (const m of req.messages) {
        for (const b of m.content) if (b.type === "text") chars += b.text.length;
      }
      return Math.max(1, Math.ceil(chars / 4));
    },
  };
}
