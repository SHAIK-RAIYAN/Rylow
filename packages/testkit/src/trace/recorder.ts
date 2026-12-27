import fs from "node:fs";
import path from "node:path";
import type { ModelClient, NormalizedRequest, StreamEvent } from "@rylow/ai";
import {
  keyOfRequest,
  sanitizeEvent,
  sanitizeText,
  serializeTrace,
  TRACE_VERSION,
  type TraceFile,
  type TraceTurn,
  toolCallsOf,
} from "./format.js";

export interface RecordingOptions {
  /** Where the JSONL golden trace is written (after every turn, so a crash keeps what ran). */
  path?: string | undefined;
  /** Workspace roots to replace with <ROOT>. */
  roots?: string[] | undefined;
  model?: string | undefined;
  note?: string | undefined;
  now?: (() => Date) | undefined;
}

export interface RecordingClient extends ModelClient {
  /** The trace recorded so far. */
  trace(): TraceFile;
}

/**
 * Opt-in recorder: wraps a real ModelClient, passes every event through unchanged,
 * and writes a redacted copy (secrets removed, root replaced) as a golden trace.
 * Nothing is recorded unless this wrapper is used.
 */
export function createRecordingModelClient(
  inner: ModelClient,
  options: RecordingOptions = {},
): RecordingClient {
  const roots = options.roots ?? [];
  const trace: TraceFile = {
    header: {
      kind: "header",
      version: TRACE_VERSION,
      model: options.model ?? "unknown",
      recordedAt: (options.now?.() ?? new Date()).toISOString(),
      ...(options.note ? { note: options.note } : {}),
    },
    turns: [],
  };

  const persist = () => {
    if (!options.path) return;
    fs.mkdirSync(path.dirname(options.path), { recursive: true });
    fs.writeFileSync(options.path, serializeTrace(trace), "utf-8");
  };

  const client: RecordingClient = {
    trace: () => trace,
    async *stream(req: NormalizedRequest, signal?: AbortSignal): AsyncIterable<StreamEvent> {
      const events: StreamEvent[] = [];
      const turn: TraceTurn = {
        kind: "turn",
        turn: trace.turns.length + 1,
        key: { ...keyOfRequest(req, roots), calls: [] },
        events,
      };
      try {
        for await (const event of inner.stream(req, signal)) {
          events.push(sanitizeEvent(event, roots));
          yield event;
        }
      } catch (err) {
        const e = err as { message?: string; code?: string };
        // Provider errors can echo keys or paths: same scrubbing as the events.
        turn.error = {
          message: sanitizeText(e.message ?? String(err), roots),
          ...(e.code ? { code: e.code } : {}),
        };
        throw err;
      } finally {
        turn.key.calls = toolCallsOf(events);
        trace.turns.push(turn);
        persist();
      }
    },
  };
  const count = inner.countTokens?.bind(inner);
  if (count) client.countTokens = count;
  return client;
}
