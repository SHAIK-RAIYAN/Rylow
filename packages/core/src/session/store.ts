import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import process from "node:process";
import {
  type ApprovalMode,
  generateEventId,
  generateSessionId,
  type RylowEvent,
  rylowEventSchema,
} from "@rylow/protocol";
import { canonicalWorkspaceRoot } from "@rylow/sandbox";
import {
  applyEvent,
  createInitialSessionState,
  fold,
  type SessionMeta,
  type SessionState,
} from "./fold.js";
import { readLatestSnapshot, type SessionSnapshot, writeSnapshot } from "./snapshot.js";

export interface SessionStoreOptions {
  baseDir?: string | undefined;
  inlineOutputBytes?: number | undefined;
  snapshotInterval?: number | undefined;
  onWarning?: ((msg: string) => void) | undefined;
}

export interface CreateSessionOptions extends SessionStoreOptions {
  projectRoot: string;
  projectId?: string | undefined;
  sessionId?: string | undefined;
  model?: string | undefined;
  mode?: ApprovalMode | undefined;
  title?: string | undefined;
}

export interface OpenSessionOptions extends SessionStoreOptions {
  projectId: string;
  sessionId: string;
}

/**
 * Computes project ID: first 16 hex chars of sha256(canonical realpath, lowercased on win32).
 */
export function computeProjectId(projectRoot: string): string {
  const canonical = canonicalWorkspaceRoot(projectRoot);
  const normalized = process.platform === "win32" ? canonical.toLowerCase() : canonical;
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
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
  private events: RylowEvent[] = [];
  private state: SessionState;
  private chain: Promise<void> = Promise.resolve();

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
    this.state = state;
    this.events = events;
  }

  /**
   * Create a new session in storage.
   */
  static async create(options: CreateSessionOptions): Promise<SessionStore> {
    const baseDir =
      options.baseDir ??
      path.join(
        process.env.RYLOW_HOME ||
          path.join(process.env.USERPROFILE || process.env.HOME || ".", ".rylow"),
        "sessions",
      );

    const projectId = options.projectId ?? computeProjectId(options.projectRoot);
    const sessionId = options.sessionId ?? generateSessionId();
    const sessionDir = path.join(baseDir, projectId, sessionId);

    await fs.mkdir(path.join(sessionDir, "artifacts"), { recursive: true });

    const state = createInitialSessionState(sessionId, projectId, options.projectRoot);
    if (options.title) {
      state.meta.title = options.title;
    }
    state.model.main = options.model ?? "default";
    state.mode = options.mode ?? "ask";

    const store = new SessionStore(sessionDir, state, [], options);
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
    return store;
  }

  /**
   * Open an existing session from storage with crash resilience.
   */
  static async open(options: OpenSessionOptions): Promise<SessionStore> {
    const baseDir =
      options.baseDir ??
      path.join(
        process.env.RYLOW_HOME ||
          path.join(process.env.USERPROFILE || process.env.HOME || ".", ".rylow"),
        "sessions",
      );

    const sessionDir = path.join(baseDir, options.projectId, options.sessionId);
    const eventsPath = path.join(sessionDir, "events.jsonl");

    if (!existsSync(eventsPath)) {
      throw new Error(`Session events not found at ${eventsPath}`);
    }

    const onWarning = options.onWarning ?? (() => {});
    const rawBuffer = await fs.readFile(eventsPath);
    const hasTornTail = rawBuffer.length > 0 && rawBuffer[rawBuffer.length - 1] !== 0x0a;
    let contentToParseBuffer = rawBuffer;
    let truncateOffset: number | null = null;
    let tornTailLine = "";

    if (hasTornTail) {
      const lastNewlineIdx = rawBuffer.lastIndexOf(0x0a);
      truncateOffset = lastNewlineIdx === -1 ? 0 : lastNewlineIdx + 1;
      contentToParseBuffer = rawBuffer.subarray(0, truncateOffset);
      tornTailLine = rawBuffer.subarray(truncateOffset).toString("utf8").trim();
    }

    const rawContent = contentToParseBuffer.toString("utf8");
    const rawLines = rawContent.split(/\r?\n/);

    const validEvents: RylowEvent[] = [];

    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i]?.trim();
      if (!line) continue;

      const isLastLine = i === rawLines.length - 1 && !hasTornTail;

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(line);
      } catch (err: unknown) {
        if (isLastLine) {
          onWarning(`Ignoring truncated tail line in events.jsonl: ${(err as Error).message}`);
        } else {
          onWarning(`Skipping corrupt line ${i + 1} in events.jsonl: ${(err as Error).message}`);
        }
        continue;
      }

      const parseResult = rylowEventSchema.safeParse(parsedJson);
      if (!parseResult.success) {
        onWarning(`Skipping schema-invalid event at line ${i + 1}: ${parseResult.error.message}`);
        continue;
      }

      validEvents.push(parseResult.data);
    }

    if (truncateOffset !== null) {
      if (tornTailLine.length > 0) {
        let parseDetail = "missing trailing newline";
        try {
          JSON.parse(tornTailLine);
        } catch (err: unknown) {
          parseDetail = (err as Error).message;
        }
        onWarning(
          `Ignoring truncated tail line in events.jsonl: ${parseDetail} (repaired at byte offset ${truncateOffset})`,
        );
      }
      await fs.truncate(eventsPath, truncateOffset);
    }

    // Attempt to load latest snapshot for fast resume
    let foldedState: SessionState;
    const snapshot = await readLatestSnapshot(sessionDir, onWarning);

    if (snapshot) {
      const snapshotEventIndex = validEvents.findIndex((e) => e.id === snapshot.lastEventId);
      if (snapshotEventIndex !== -1) {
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
    await store.openHandle();
    return store;
  }

  private async openHandle(): Promise<void> {
    if (!this.fileHandle) {
      this.fileHandle = await fs.open(this.eventsPath, "a+");
    }
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Saves an atomic snapshot of current session state and returns the snapshot metadata.
   */
  async saveSnapshot(): Promise<SessionSnapshot> {
    return await this.serialize(() => this.saveSnapshotUnlocked());
  }

  private async saveSnapshotUnlocked(): Promise<SessionSnapshot> {
    const lastEventId = this.state.lastEventId ?? this.events[this.events.length - 1]?.id ?? "";
    return await writeSnapshot(this.sessionDir, this.state, lastEventId, this.events.length);
  }

  /**
   * Append an event to the session.
   * Flushes immediately and calls fsync if the event is a durability boundary.
   */
  async append(event: RylowEvent): Promise<void> {
    return await this.serialize(() => this.appendUnlocked(event));
  }

  private async appendUnlocked(event: RylowEvent): Promise<void> {
    await this.openHandle();

    const line = `${JSON.stringify(event)}\n`;
    this.writeBuffer += line;
    this.events.push(event);
    applyEvent(this.state, event);

    if (this.snapshotInterval > 0 && this.events.length % this.snapshotInterval === 0) {
      await this.saveSnapshotUnlocked();
    }

    if (isFsyncBoundary(event.type)) {
      await this.flushUnlocked(true);
    }
  }

  /**
   * Append multiple events in a single batch.
   */
  async appendBatch(events: RylowEvent[]): Promise<void> {
    if (events.length === 0) return;
    return await this.serialize(() => this.appendBatchUnlocked(events));
  }

  private async appendBatchUnlocked(events: RylowEvent[]): Promise<void> {
    await this.openHandle();

    const oldLength = this.events.length;
    let requiresSync = false;
    for (const event of events) {
      this.writeBuffer += `${JSON.stringify(event)}\n`;
      this.events.push(event);
      applyEvent(this.state, event);
      if (isFsyncBoundary(event.type)) {
        requiresSync = true;
      }
    }

    const newLength = this.events.length;
    if (
      this.snapshotInterval > 0 &&
      Math.floor(newLength / this.snapshotInterval) > Math.floor(oldLength / this.snapshotInterval)
    ) {
      await this.saveSnapshotUnlocked();
    }

    await this.flushUnlocked(requiresSync);
  }

  /**
   * Flush write buffer to disk and optionally sync.
   */
  async flush(sync = false): Promise<void> {
    return await this.serialize(() => this.flushUnlocked(sync));
  }

  private async flushUnlocked(sync = false): Promise<void> {
    if (this.writeBuffer.length > 0 && this.fileHandle) {
      const buf = this.writeBuffer;
      this.writeBuffer = "";
      await this.fileHandle.write(buf);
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

  private async writeMeta(): Promise<void> {
    const meta: SessionMeta = {
      ...this.state.meta,
      updatedAt: this.state.meta.updatedAt ?? new Date().toISOString(),
    };
    await fs.writeFile(
      this.metaPath,
      JSON.stringify(
        {
          ...meta,
          lastEventId: this.state.lastEventId,
        },
        null,
        2,
      ),
      "utf8",
    );
  }

  /**
   * Content-addressed storage for large tool outputs (> 8 KB).
   */
  async saveArtifact(content: Buffer | string): Promise<string> {
    const buf = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    const hash = createHash("sha256").update(buf).digest("hex");
    const artifactPath = path.join(this.artifactsDir, `${hash}.bin`);

    if (!existsSync(artifactPath)) {
      await fs.writeFile(artifactPath, buf);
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
  async close(): Promise<void> {
    return await this.serialize(async () => {
      await this.flushUnlocked(true);
      if (this.fileHandle) {
        await this.fileHandle.close();
        this.fileHandle = null;
      }
    });
  }
}
