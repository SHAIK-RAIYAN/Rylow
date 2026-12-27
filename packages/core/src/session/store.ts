import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import {
  type ApprovalMode,
  ErrorCode,
  generateEventId,
  generateSessionId,
  type RylowEvent,
  rylowEventSchema,
} from "@rylow/protocol";
import { redactSecrets } from "@rylow/sandbox";
import {
  applyEvent,
  createInitialSessionState,
  fold,
  type SessionMeta,
  type SessionState,
} from "./fold.js";
import { acquireSessionLock } from "./lock.js";
import { readLatestSnapshot, type SessionSnapshot, writeSnapshot } from "./snapshot.js";

export interface SessionStoreOptions {
  baseDir?: string | undefined;
  inlineOutputBytes?: number | undefined;
  snapshotInterval?: number | undefined;
  onWarning?: ((msg: string) => void) | undefined;
  /** "boundary" (default) syncs at turn/tool ends; "always" syncs every event. Every event is written at once either way. */
  fsyncPolicy?: "boundary" | "always" | undefined;
  /** Take the single-writer lock (default true). Read-only callers pass false. */
  lock?: boolean | undefined;
}

export interface CreateSessionOptions extends SessionStoreOptions {
  projectRoot: string;
  projectId?: string | undefined;
  sessionId?: string | undefined;
  /** Folder name under baseDir/projectId (default: the session id). */
  dirName?: string | undefined;
  model?: string | undefined;
  mode?: ApprovalMode | undefined;
  title?: string | undefined;
}

export interface OpenSessionOptions extends SessionStoreOptions {
  projectId: string;
  sessionId: string;
}

/**
 * Computes project ID: first 16 hex chars of sha256(realpath).
 * The realpath collapses symlinks, junctions and 8.3 short names. On Windows the
 * path is also lowercased because the filesystem is case-insensitive, so `E:\X`
 * and `e:\x` map to the same project (and therefore the same sessions).
 */
export function computeProjectId(projectRoot: string): string {
  let resolved = path.resolve(projectRoot);
  try {
    resolved = realpathSync.native(resolved);
  } catch {
    // Path does not exist (yet): hash the resolved path as-is.
  }
  if (process.platform === "win32") {
    resolved = resolved.toLowerCase();
  }
  return createHash("sha256").update(resolved).digest("hex").slice(0, 16);
}

/**
 * Returns whether an event type is a durability boundary requiring fsync.
 * From CANONICAL_SPEC & PROJECT_MEMORY_AND_SESSIONS §2.2:
 * "Rylow calls fsync after turn.completed, tool.completed, checkpoint.created,
 * agent.completed and session.ended."
 */
export function isFsyncBoundary(eventType: RylowEvent["type"]): boolean {
  return (
    eventType === "turn.completed" ||
    eventType === "tool.completed" ||
    eventType === "checkpoint.created" ||
    eventType === "agent.completed" ||
    eventType === "session.ended"
  );
}

/** Root folder of all sessions: RYLOW_HOME, else the OS home (same as the rest of the runtime). */
export function defaultSessionsDir(): string {
  return path.join(process.env.RYLOW_HOME || path.join(os.homedir(), ".rylow"), "sessions");
}

/** Redacts secrets in a serialized event; falls back to string-by-string when the text breaks JSON. */
export function redactEventLine(event: RylowEvent): string {
  const line = JSON.stringify(event);
  const redacted = redactSecrets(line);
  if (redacted === line) return line;
  try {
    JSON.parse(redacted);
    return redacted;
  } catch {
    return JSON.stringify(event, (_k, v: unknown) =>
      typeof v === "string" ? redactSecrets(v) : v,
    );
  }
}

export class SessionStore {
  readonly sessionDir: string;
  readonly artifactsDir: string;
  readonly eventsPath: string;
  readonly metaPath: string;
  readonly snapshotPath: string;
  readonly snapshotsDir: string;
  readonly inlineOutputBytes: number;
  readonly snapshotInterval: number;
  private readonly onWarning: (msg: string) => void;

  private fileHandle: fs.FileHandle | null = null;
  private writeBuffer: string = "";
  /** Tail of the write queue: appends and flushes run one at a time. */
  private chain: Promise<void> = Promise.resolve();
  private events: RylowEvent[] = [];
  private state: SessionState;
  private onAppended: ((event: RylowEvent) => void) | undefined;
  private readonly fsyncPolicy: "boundary" | "always";
  private releaseLock: (() => Promise<void>) | null = null;
  /** Call ids whose tool result line was skipped on open as unreadable (see findInterruptedToolCalls). */
  skippedSettledCallIds: ReadonlySet<string> = new Set();

  private constructor(
    sessionDir: string,
    state: SessionState,
    events: RylowEvent[],
    options?: SessionStoreOptions,
  ) {
    this.sessionDir = sessionDir;
    this.artifactsDir = path.join(sessionDir, "artifacts");
    this.eventsPath = path.join(sessionDir, "events.jsonl");
    this.metaPath = path.join(sessionDir, "meta.json");
    this.snapshotPath = path.join(sessionDir, "snapshot.json");
    this.snapshotsDir = path.join(sessionDir, "snapshots");
    this.inlineOutputBytes = options?.inlineOutputBytes ?? 8192;
    this.snapshotInterval = options?.snapshotInterval ?? 500;
    this.onWarning = options?.onWarning ?? (() => {});
    this.fsyncPolicy = options?.fsyncPolicy ?? "boundary";
    this.state = state;
    this.events = events;
  }

  /**
   * Create a new session in storage.
   */
  static async create(options: CreateSessionOptions): Promise<SessionStore> {
    const baseDir = options.baseDir ?? defaultSessionsDir();

    const projectId = options.projectId ?? computeProjectId(options.projectRoot);
    const sessionId = options.sessionId ?? generateSessionId();
    const sessionDir = path.join(baseDir, projectId, options.dirName ?? sessionId);

    await fs.mkdir(path.join(sessionDir, "artifacts"), { recursive: true });
    const releaseLock = options.lock === false ? null : await acquireSessionLock(sessionDir);

    const state = createInitialSessionState(sessionId, projectId, options.projectRoot);
    if (options.title) {
      state.meta.title = options.title;
    }
    state.model.main = options.model ?? "default";
    state.mode = options.mode ?? "ask";

    const store = new SessionStore(sessionDir, state, [], options);
    store.releaseLock = releaseLock;
    try {
      await store.openHandle();

      // Append initial session.started event
      const startEvent: RylowEvent = {
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: sessionId,
        agent: "main",
        type: "session.started",
        data: {
          projectId,
          cwd: options.projectRoot,
          model: state.model.main,
          mode: state.mode,
        },
      };

      await store.append(startEvent);
      await store.fsync();
    } catch (err) {
      // A half-created session must not keep its directory locked.
      await store.close().catch(() => {});
      throw err;
    }
    return store;
  }

  /**
   * Open an existing session from storage with crash resilience.
   */
  static async open(options: OpenSessionOptions): Promise<SessionStore> {
    const baseDir = options.baseDir ?? defaultSessionsDir();

    const sessionDir = path.join(baseDir, options.projectId, options.sessionId);
    const eventsPath = path.join(sessionDir, "events.jsonl");

    if (!existsSync(eventsPath)) {
      throw new Error(`Session events not found at ${eventsPath}`);
    }

    const onWarning = options.onWarning ?? (() => {});
    const releaseLock = options.lock === false ? null : await acquireSessionLock(sessionDir);
    try {
      return await SessionStore.openLocked(options, sessionDir, eventsPath, onWarning, releaseLock);
    } catch (err) {
      await releaseLock?.();
      throw err;
    }
  }

  private static async openLocked(
    options: OpenSessionOptions,
    sessionDir: string,
    eventsPath: string,
    onWarning: (msg: string) => void,
    releaseLock: (() => Promise<void>) | null,
  ): Promise<SessionStore> {
    const rawBytes = await fs.readFile(eventsPath);
    const rawLines = rawBytes.toString("utf8").split(/\r?\n/);
    const endsMidLine = rawBytes.length > 0 && rawBytes[rawBytes.length - 1] !== 0x0a;
    let tailJsonOk = false;
    const settledCallIds = new Set<string>();

    const validEvents: RylowEvent[] = [];

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i]?.trim();
      if (!line) continue;

      const isLastLine = i === rawLines.length - 1;

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(line);
      } catch (err: unknown) {
        if (isLastLine && endsMidLine) {
          onWarning(`Ignoring truncated tail line in events.jsonl: ${(err as Error).message}`);
        } else {
          onWarning(`Skipping corrupt line ${i + 1} in events.jsonl: ${(err as Error).message}`);
        }
        continue;
      }

      if (isLastLine) tailJsonOk = true;
      const parseResult = rylowEventSchema.safeParse(parsedJson);
      if (!parseResult.success) {
        // A tool result this version cannot read still means the call ran: resume must not
        // report it as interrupted.
        const o = parsedJson as { type?: unknown; data?: { callId?: unknown } } | null;
        if (
          typeof o?.type === "string" &&
          /^tool.(completed|failed|cancelled)$/.test(o.type) &&
          typeof o.data?.callId === "string"
        ) {
          settledCallIds.add(o.data.callId);
        }
        onWarning(`Skipping schema-invalid event at line ${i + 1}: ${parseResult.error.message}`);
        continue;
      }

      validEvents.push(parseResult.data);
    }

    // A crash mid-write leaves a last line without its newline. A complete
    // event only lacks the terminator (even one this version cannot read, so a
    // newer Rylow's event is kept); anything else is a torn fragment that
    // is cut off, so the next append starts on a fresh line instead of being
    // glued onto it (and lost on the next load).
    let tornBytes = 0;
    if (endsMidLine) {
      if (tailJsonOk) {
        await fs.appendFile(eventsPath, "\n", "utf8");
      } else {
        const keep = rawBytes.lastIndexOf(0x0a) + 1;
        tornBytes = rawBytes.length - keep;
        await fs.truncate(eventsPath, keep);
      }
    }

    // Attempt to load latest snapshot for fast resume
    let foldedState: SessionState;
    const snapshot = await readLatestSnapshot(sessionDir, onWarning);

    if (snapshot) {
      const snapshotEventIndex = validEvents.findIndex((e) => e.id === snapshot.lastEventId);
      const oldSnapshot =
        snapshot.state.summaries === undefined &&
        validEvents.slice(0, snapshotEventIndex + 1).some((e) => e.type === "context.compacted");
      if (oldSnapshot) {
        // A snapshot from before summaries were stored would lose them: fold everything.
        foldedState = fold(validEvents);
      } else if (snapshotEventIndex !== -1) {
        // Fast resume: fold only tail events occurring after the snapshot
        const tailEvents = validEvents.slice(snapshotEventIndex + 1);
        foldedState = fold(tailEvents, snapshot.state);
      } else {
        onWarning("Snapshot lastEventId not found in events.jsonl; falling back to full fold");
        foldedState = fold(validEvents);
      }
    } else {
      foldedState = fold(validEvents);
    }

    const store = new SessionStore(sessionDir, foldedState, validEvents, options);
    store.releaseLock = releaseLock;
    store.skippedSettledCallIds = settledCallIds;
    await store.openHandle();
    if (tornBytes > 0) {
      const message = `Removed a torn ${tornBytes}-byte tail line from events.jsonl (interrupted write).`;
      await store.append({
        v: 1,
        id: generateEventId(),
        ts: new Date().toISOString(),
        session: foldedState.meta.id,
        agent: "main",
        type: "error.raised",
        data: {
          severity: "warning",
          error: {
            code: ErrorCode.STORE_CORRUPT_LINE,
            class: "store",
            retryable: false,
            audience: "user",
            userMessage: message,
          },
        },
      });
      await store.fsync();
    }
    return store;
  }

  private async openHandle(): Promise<void> {
    if (!this.fileHandle) {
      this.fileHandle = await fs.open(this.eventsPath, "a+");
    }
  }

  /**
   * Saves an atomic snapshot of current session state and returns the snapshot metadata.
   */
  async saveSnapshot(): Promise<SessionSnapshot> {
    const lastEventId = this.state.lastEventId ?? this.events[this.events.length - 1]?.id ?? "";
    return await writeSnapshot(this.sessionDir, this.state, lastEventId, this.events.length);
  }

  /**
   * Runs `fn` after every previously queued write has settled, so concurrent
   * callers (parallel tool callbacks) never interleave buffer swaps or writes.
   */
  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Registers a callback that sees every event right after it is recorded
   * (the recall index uses it). It must not throw; failures are reported as warnings.
   */
  setOnAppended(fn: ((event: RylowEvent) => void) | undefined): void {
    this.onAppended = fn;
  }

  private notifyAppended(event: RylowEvent): void {
    if (!this.onAppended) return;
    try {
      this.onAppended(event);
    } catch (err) {
      this.onWarning(`onAppended hook failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Append an event to the session. The line is written at once (a crash loses
   * at most the event being written); fsync runs at durability boundaries, or on
   * every event with fsyncPolicy "always". Secrets are redacted in the file.
   */
  append(event: RylowEvent): Promise<void> {
    return this.appendBatch([event]);
  }

  /**
   * Append multiple events in a single batch.
   */
  appendBatch(events: RylowEvent[]): Promise<void> {
    if (events.length === 0) return Promise.resolve();
    return this.serialize(async () => {
      await this.openHandle();

      const oldLength = this.events.length;
      let requiresSync = this.fsyncPolicy === "always";
      for (const event of events) {
        this.checkSchema(event);
        this.writeBuffer += `${redactEventLine(event)}\n`;
        this.events.push(event);
        applyEvent(this.state, event);
        this.notifyAppended(event);
        if (isFsyncBoundary(event.type)) {
          requiresSync = true;
        }
      }

      // The event log is the source of truth: write it before the snapshot, and
      // never let a snapshot failure fail (or skip) the append.
      await this.flushQuietly(requiresSync);

      const newLength = this.events.length;
      if (
        this.snapshotInterval > 0 &&
        Math.floor(newLength / this.snapshotInterval) >
          Math.floor(oldLength / this.snapshotInterval)
      ) {
        try {
          await this.saveSnapshot();
        } catch (err) {
          this.onWarning(
            `Could not save a snapshot: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    });
  }

  private warnedTypes = new Set<string>();

  /** Warns once per event type when a writer produced something the reader would drop. */
  private checkSchema(event: RylowEvent): void {
    if (this.warnedTypes.has(event.type)) return;
    const res = rylowEventSchema.safeParse(event);
    if (!res.success) {
      this.warnedTypes.add(event.type);
      this.onWarning(
        `Event '${event.type}' does not match the event schema and may be skipped on resume.`,
      );
    }
  }

  /** Flush that keeps the buffer on failure and reports it as a warning. */
  private async flushQuietly(sync: boolean): Promise<void> {
    try {
      await this.flushUnlocked(sync);
    } catch (err) {
      this.onWarning(
        `Could not write the session log (will retry): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Flush write buffer to disk and optionally sync. Throws when the write fails;
   * the unwritten lines stay buffered for the next attempt.
   */
  flush(sync = false): Promise<void> {
    return this.serialize(() => this.flushUnlocked(sync));
  }

  private async flushUnlocked(sync: boolean): Promise<void> {
    if (this.writeBuffer.length > 0 && this.fileHandle) {
      // Take the buffer before awaiting so lines appended meanwhile are
      // neither lost nor written twice; put it back if the write fails.
      const buf = this.writeBuffer;
      this.writeBuffer = "";
      try {
        await this.fileHandle.write(buf);
      } catch (err) {
        this.writeBuffer = buf + this.writeBuffer;
        throw err;
      }
    }

    if (sync && this.fileHandle) {
      await this.fileHandle.sync();
      await this.writeMeta();
    }
  }

  /**
   * Explicit fsync call.
   */
  async fsync(): Promise<void> {
    await this.flush(true);
  }

  /** Atomic (temp file + rename) so a crash never leaves a torn meta.json. Best effort. */
  private async writeMeta(): Promise<void> {
    const meta: SessionMeta = {
      ...this.state.meta,
      updatedAt: this.state.meta.updatedAt ?? new Date().toISOString(),
    };
    const tmp = `${this.metaPath}.tmp.${process.pid}`;
    try {
      await fs.writeFile(
        tmp,
        JSON.stringify({ ...meta, lastEventId: this.state.lastEventId }, null, 2),
        "utf8",
      );
      await fs.rename(tmp, this.metaPath);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      this.onWarning(
        `Could not update meta.json: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Content-addressed storage for large tool outputs (> 8 KB). Written to a temp
   * file and renamed, so a racing or interrupted write never leaves a partial artifact.
   */
  async saveArtifact(content: Buffer | string): Promise<string> {
    const buf = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    const hash = createHash("sha256").update(buf).digest("hex");
    const artifactPath = path.join(this.artifactsDir, `${hash}.bin`);

    const existing = await fs.stat(artifactPath).catch(() => null);
    if (existing?.size !== buf.length) {
      const tmp = `${artifactPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2)}`;
      await fs.writeFile(tmp, buf);
      await fs.rename(tmp, artifactPath);
    }

    return `sha256:${hash}`;
  }

  /**
   * Read artifact by ref (`sha256:<hash>`).
   */
  async readArtifact(ref: string): Promise<Buffer> {
    const hash = ref.startsWith("sha256:") ? ref.slice(7) : ref;
    const artifactPath = path.join(this.artifactsDir, `${hash}.bin`);
    return await fs.readFile(artifactPath);
  }

  getEvents(): readonly RylowEvent[] {
    return this.events;
  }

  getState(): SessionState {
    return this.state;
  }

  get sessionId(): string {
    return this.state.meta.id;
  }

  /**
   * Close file handle and sync remaining data.
   */
  close(): Promise<void> {
    return this.serialize(async () => {
      try {
        await this.flushUnlocked(true);
      } finally {
        if (this.fileHandle) {
          await this.fileHandle.close();
          this.fileHandle = null;
        }
        const release = this.releaseLock;
        this.releaseLock = null;
        await release?.();
      }
    });
  }
}
