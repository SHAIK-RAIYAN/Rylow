/**
 * Paces streamed assistant text so it reads as steady lines instead of ragged
 * bursts, and never falls far behind the model.
 *
 * Text goes in as it arrives from the model; `release(now)` says how much of it
 * to show on this tick. Whole lines are shown one per tick while the backlog is
 * small. Once the backlog reaches 8 lines or its oldest text is 120 ms old the
 * pacer catches up (everything at once) and stays in catch-up until the backlog
 * is at most 2 lines and at most 40 ms old. Text is never held longer than
 * 250 ms, and a half-written line is shown once it is 60 ms old. At the end of
 * the stream `flush()` returns everything.
 */

export const PACER_CATCHUP_LINES = 8;
export const PACER_CATCHUP_AGE_MS = 120;
export const PACER_EXIT_LINES = 2;
export const PACER_EXIT_AGE_MS = 40;
export const PACER_MAX_LAG_MS = 250;
export const PACER_PARTIAL_MS = 60;

interface Chunk {
  text: string;
  at: number;
}

export type PacerMode = "adaptive" | "coalesce";

export class StreamPacer {
  private chunks: Chunk[] = [];
  private catchingUp = false;

  constructor(private mode: PacerMode = "adaptive") {}

  setMode(mode: PacerMode): void {
    this.mode = mode;
  }

  push(text: string, now: number): void {
    if (text) this.chunks.push({ text, at: now });
  }

  get pending(): boolean {
    return this.chunks.length > 0;
  }

  get inCatchUp(): boolean {
    return this.catchingUp;
  }

  /** Characters waiting. */
  get backlog(): number {
    let n = 0;
    for (const c of this.chunks) n += c.text.length;
    return n;
  }

  /** Complete lines waiting (newlines in the backlog). */
  get backlogLines(): number {
    let n = 0;
    for (const c of this.chunks) for (const ch of c.text) if (ch === "\n") n++;
    return n;
  }

  /** Everything, now (end of the stream, an interrupt, any non-text event). */
  flush(): string {
    this.catchingUp = false;
    return this.drain();
  }

  private drain(): string {
    const all = this.chunks.map((c) => c.text).join("");
    this.chunks = [];
    return all;
  }

  /** The text to show on this tick (possibly empty). */
  release(now: number): string {
    const first = this.chunks[0];
    if (!first) return "";
    const age = now - first.at;
    if (this.mode === "coalesce") return this.drain();

    const lines = this.backlogLines;
    if (!this.catchingUp && (lines >= PACER_CATCHUP_LINES || age >= PACER_CATCHUP_AGE_MS)) {
      this.catchingUp = true;
    } else if (this.catchingUp && lines <= PACER_EXIT_LINES && age <= PACER_EXIT_AGE_MS) {
      this.catchingUp = false;
    }
    if (age >= PACER_MAX_LAG_MS || this.catchingUp) return this.drain();

    const joined = this.chunks.map((c) => c.text).join("");
    const nl = joined.indexOf("\n");
    if (nl >= 0) return this.take(joined, nl + 1);
    // A half-written line: show it once it is old enough, not word by word.
    return age >= PACER_PARTIAL_MS ? this.drain() : "";
  }

  /** Removes `n` leading characters of `joined` from the queue and returns them. */
  private take(joined: string, n: number): string {
    const out = joined.slice(0, n);
    let left = n;
    while (left > 0 && this.chunks[0]) {
      const c = this.chunks[0];
      if (c.text.length <= left) {
        left -= c.text.length;
        this.chunks.shift();
      } else {
        c.text = c.text.slice(left);
        left = 0;
      }
    }
    return out;
  }
}
