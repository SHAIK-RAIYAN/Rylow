import type { RylowEvent } from "@rylow/protocol";
import {
  describeEventForIndex,
  extractEventBody,
  type SqliteSessionIndex,
} from "./index-sqlite.js";
import type { SessionStore } from "./store.js";

/**
 * Keeps the recall index in step with one live session: catches the index up
 * from events.jsonl when it is missing or behind, then indexes every event the
 * store appends. Streaming deltas are never stored, so never indexed. A failing
 * index write is reported through `onWarning` and never blocks the session.
 */
export class SessionIndexer {
  private turn = 0;

  constructor(
    private readonly index: SqliteSessionIndex,
    private readonly session: SessionStore,
    private readonly onWarning: (message: string) => void = () => {},
  ) {}

  /** Catches up, then follows the session. Returns the indexer for chaining. */
  attach(): this {
    const sessionId = this.session.sessionId;
    const events = this.session.getEvents();
    try {
      if (this.index.countSessionEvents(sessionId) !== events.length) {
        this.index.rebuildFromEvents(events, sessionId);
      }
    } catch (err) {
      this.onWarning(
        `Recall index could not be rebuilt: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    this.turn = events.filter((e) => e.type === "turn.started").length;
    this.session.setOnAppended((event) => this.onAppended(event));
    return this;
  }

  private onAppended(event: RylowEvent): void {
    if (event.type === "turn.started") this.turn += 1;
    try {
      this.index.indexEvent(
        describeEventForIndex(event, Math.max(1, this.turn), this.session.sessionId),
        extractEventBody(event),
      );
    } catch (err) {
      this.onWarning(
        `Recall index write failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
