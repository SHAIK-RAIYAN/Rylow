import type { DatabaseSync } from "node:sqlite";
import type { RylowEvent } from "@rylow/protocol";
import { redactSecrets } from "@rylow/sandbox";

/**
 * node:sqlite is loaded on first use, not at import: importing it prints an
 * ExperimentalWarning, and most sessions never need it.
 */
function openDatabase(location: string): DatabaseSync {
  const mod = process.getBuiltinModule?.("node:sqlite") as typeof import("node:sqlite") | undefined;
  if (!mod) {
    throw new Error("SQLITE_UNAVAILABLE: node:sqlite is not available on this Node version.");
  }
  return new mod.DatabaseSync(location);
}

export interface SessionRecord {
  id: string;
  projectId: string;
  projectRoot: string;
  title?: string | undefined;
  status: "active" | "ended" | "interrupted" | "waiting_approval";
  model?: string | undefined;
  createdAt: string;
  updatedAt: string;
  parentSession?: string | undefined;
  forkedAtEvent?: string | undefined;
  turns?: number | undefined;
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  costUsd?: number | undefined;
  lastEventId?: string | undefined;
}

export interface EventMetaRecord {
  eventId: string;
  sessionId: string;
  agent: string;
  turn: number;
  kind: string;
  ts: string;
  trust: "trusted" | "untrusted" | "sanitized";
}

export interface EventSearchResult {
  rowid: number;
  eventId: string;
  sessionId: string;
  agent: string;
  turn: number;
  kind: string;
  ts: string;
  trust: string;
}

export interface RecallHitRecord {
  event: string;
  turn: number;
  kind: string;
  snippet: string;
  score: number;
  trust: string;
}

export interface SearchRecallOptions {
  query?: string | undefined;
  sessionId?: string | undefined;
  kinds?: string[] | undefined;
  limit?: number | undefined;
  around?: string | undefined;
  resolveBody?: ((eventId: string) => string | undefined) | undefined;
}

export interface MemoryFactRecord {
  id: string;
  projectId: string;
  text: string;
  kind:
    | "architecture"
    | "convention"
    | "command"
    | "gotcha"
    | "dependency"
    | "decision"
    | "preference";
  status: "active" | "stale" | "superseded" | "rejected";
  anchors: string; // JSON string
  source: string; // JSON string
  updatedAt: string;
}

export interface CodeFileRecord {
  projectId: string;
  path: string;
  mtimeMs: number;
  size: number;
  lang: string;
  hash: string;
}

export interface CodeSymbolRecord {
  projectId: string;
  path: string;
  name: string;
  kind: string;
  line: number;
  signature?: string | undefined;
}

export interface CodeEdgeRecord {
  projectId: string;
  src: string;
  dst: string;
  kind: "import" | "reference";
  weight: number;
}

export interface CodeSearchResult {
  path: string;
  startLine: number;
  body: string;
}

/**
 * SQLite session and memory index backed by node:sqlite DatabaseSync with FTS5.
 * Normative reference: docs/blueprint/agent/PROJECT_MEMORY_AND_SESSIONS.md §2.4
 */
export class SqliteSessionIndex {
  private readonly db: DatabaseSync;

  constructor(location: string = ":memory:") {
    this.db = openDatabase(location);
    this.initSchema(location !== ":memory:");
  }

  static isAvailable(): boolean {
    try {
      const testDb = openDatabase(":memory:");
      testDb.exec("CREATE VIRTUAL TABLE _test_fts USING fts5(col);");
      testDb.close();
      return true;
    } catch {
      return false;
    }
  }

  private initSchema(enableWal: boolean): void {
    if (enableWal) {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    // Several rylow processes share ~/.rylow/index.db: wait for a lock instead of failing.
    this.db.exec("PRAGMA busy_timeout = 3000;");
    // v1 kept session_events_fts contentless, which corrupted deletes and made
    // "rebuild" illegal. v2 stores the body. The index is derived data: an old
    // table is dropped and refilled from events.jsonl.
    const version = Number(
      (this.db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined)
        ?.user_version ?? 0,
    );
    if (version === 1) {
      this.db.exec("DROP TABLE IF EXISTS session_events_fts; DELETE FROM events_meta;");
    }
    this.db.exec("PRAGMA user_version = 2;");

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        project_root TEXT NOT NULL,
        title TEXT,
        status TEXT NOT NULL,
        model TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        parent_session TEXT,
        forked_at_event TEXT,
        turns INTEGER DEFAULT 0,
        input_tokens INTEGER DEFAULT 0,
        output_tokens INTEGER DEFAULT 0,
        cost_usd REAL,
        last_event_id TEXT
      );
      CREATE INDEX IF NOT EXISTS sessions_project ON sessions(project_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS events_meta (
        rowid INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT UNIQUE NOT NULL,
        session_id TEXT NOT NULL,
        agent TEXT NOT NULL,
        turn INTEGER,
        kind TEXT NOT NULL,
        ts TEXT NOT NULL,
        trust TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS session_events_fts USING fts5(
        body,
        tokenize='unicode61 remove_diacritics 2'
      );

      CREATE TABLE IF NOT EXISTS memory_facts (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        text TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        anchors TEXT NOT NULL,
        source TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        text,
        content='memory_facts',
        content_rowid='rowid'
      );

      CREATE TRIGGER IF NOT EXISTS memory_facts_ai AFTER INSERT ON memory_facts BEGIN
        INSERT INTO memory_fts(rowid, text) VALUES (new.rowid, new.text);
      END;
      CREATE TRIGGER IF NOT EXISTS memory_facts_ad AFTER DELETE ON memory_facts BEGIN
        INSERT INTO memory_fts(memory_fts, rowid, text) VALUES('delete', old.rowid, old.text);
      END;
      CREATE TRIGGER IF NOT EXISTS memory_facts_au AFTER UPDATE ON memory_facts BEGIN
        INSERT INTO memory_fts(memory_fts, rowid, text) VALUES('delete', old.rowid, old.text);
        INSERT INTO memory_fts(rowid, text) VALUES (new.rowid, new.text);
      END;

      CREATE TABLE IF NOT EXISTS code_files (
        project_id TEXT,
        path TEXT,
        mtime_ms INTEGER,
        size INTEGER,
        lang TEXT,
        hash TEXT,
        PRIMARY KEY(project_id, path)
      );

      CREATE TABLE IF NOT EXISTS code_symbols (
        project_id TEXT,
        path TEXT,
        name TEXT,
        kind TEXT,
        line INTEGER,
        signature TEXT
      );
      CREATE INDEX IF NOT EXISTS code_symbols_name ON code_symbols(project_id, name);

      CREATE TABLE IF NOT EXISTS code_edges (
        project_id TEXT,
        src TEXT,
        dst TEXT,
        kind TEXT,
        weight REAL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS code_fts USING fts5(
        path UNINDEXED,
        start_line UNINDEXED,
        body,
        tokenize='unicode61'
      );

      CREATE TABLE IF NOT EXISTS code_vectors (
        project_id TEXT,
        chunk_id TEXT PRIMARY KEY,
        path TEXT,
        start_line INTEGER,
        dim INTEGER,
        vec BLOB,
        model TEXT
      );
    `);
  }

  indexSession(s: SessionRecord): void {
    const stmt = this.db.prepare(`
      INSERT INTO sessions (
        id, project_id, project_root, title, status, model,
        created_at, updated_at, parent_session, forked_at_event,
        turns, input_tokens, output_tokens, cost_usd, last_event_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        project_id=excluded.project_id,
        project_root=excluded.project_root,
        title=excluded.title,
        status=excluded.status,
        model=excluded.model,
        updated_at=excluded.updated_at,
        parent_session=excluded.parent_session,
        forked_at_event=excluded.forked_at_event,
        turns=excluded.turns,
        input_tokens=excluded.input_tokens,
        output_tokens=excluded.output_tokens,
        cost_usd=excluded.cost_usd,
        last_event_id=excluded.last_event_id
    `);

    stmt.run(
      s.id,
      s.projectId,
      s.projectRoot,
      s.title ?? null,
      s.status,
      s.model ?? null,
      s.createdAt,
      s.updatedAt,
      s.parentSession ?? null,
      s.forkedAtEvent ?? null,
      s.turns ?? 0,
      s.inputTokens ?? 0,
      s.outputTokens ?? 0,
      s.costUsd ?? 0,
      s.lastEventId ?? null,
    );
  }

  getSession(id: string): SessionRecord | null {
    const stmt = this.db.prepare("SELECT * FROM sessions WHERE id = ?");
    const row = stmt.get(id) as Record<string, unknown> | undefined;
    if (!row) return null;

    return {
      id: String(row.id),
      projectId: String(row.project_id),
      projectRoot: String(row.project_root),
      title: row.title != null ? String(row.title) : undefined,
      status: row.status as SessionRecord["status"],
      model: row.model != null ? String(row.model) : undefined,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      parentSession: row.parent_session != null ? String(row.parent_session) : undefined,
      forkedAtEvent: row.forked_at_event != null ? String(row.forked_at_event) : undefined,
      turns: Number(row.turns ?? 0),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      costUsd: Number(row.cost_usd ?? 0),
      lastEventId: row.last_event_id != null ? String(row.last_event_id) : undefined,
    };
  }

  listSessions(projectId?: string): SessionRecord[] {
    const query = projectId
      ? "SELECT * FROM sessions WHERE project_id = ? ORDER BY updated_at DESC"
      : "SELECT * FROM sessions ORDER BY updated_at DESC";

    const stmt = this.db.prepare(query);
    const rows = (projectId ? stmt.all(projectId) : stmt.all()) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      projectRoot: String(row.project_root),
      title: row.title != null ? String(row.title) : undefined,
      status: row.status as SessionRecord["status"],
      model: row.model != null ? String(row.model) : undefined,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      parentSession: row.parent_session != null ? String(row.parent_session) : undefined,
      forkedAtEvent: row.forked_at_event != null ? String(row.forked_at_event) : undefined,
      turns: Number(row.turns ?? 0),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      costUsd: Number(row.cost_usd ?? 0),
      lastEventId: row.last_event_id != null ? String(row.last_event_id) : undefined,
    }));
  }

  /** Number of events indexed for a session (used to detect a stale or missing index). */
  countSessionEvents(sessionId: string): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM events_meta WHERE session_id = ?")
      .get(sessionId) as { n?: number } | undefined;
    return Number(row?.n ?? 0);
  }

  /** Indexes one event. Secrets are redacted before they reach the index; re-indexing is a no-op. */
  indexEvent(meta: EventMetaRecord, body: string): number {
    const insertMeta = this.db.prepare(`
      INSERT INTO events_meta (event_id, session_id, agent, turn, kind, ts, trust)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_id) DO NOTHING
    `);

    const result = insertMeta.run(
      meta.eventId,
      meta.sessionId,
      meta.agent,
      meta.turn,
      meta.kind,
      meta.ts,
      meta.trust,
    );

    if (Number(result.changes) === 0) {
      const existing = this.db
        .prepare("SELECT rowid FROM events_meta WHERE event_id = ?")
        .get(meta.eventId) as { rowid?: number } | undefined;
      return Number(existing?.rowid ?? 0);
    }
    const rowid = Number(result.lastInsertRowid);

    const insertFts = this.db.prepare(`
      INSERT INTO session_events_fts (rowid, body)
      VALUES (?, ?)
    `);
    insertFts.run(rowid, redactSecrets(body));

    return rowid;
  }

  searchEvents(
    query: string,
    options?: { sessionId?: string; limit?: number },
  ): EventSearchResult[] {
    const limit = options?.limit ?? 50;
    const sanitized = query.trim();
    if (!sanitized) return [];

    if (options?.sessionId) {
      const stmt = this.db.prepare(`
        SELECT m.rowid, m.event_id, m.session_id, m.agent, m.turn, m.kind, m.ts, m.trust
        FROM session_events_fts f
        JOIN events_meta m ON f.rowid = m.rowid
        WHERE session_events_fts MATCH ? AND m.session_id = ?
        ORDER BY f.rank
        LIMIT ?
      `);
      const rows = stmt.all(sanitized, options.sessionId, limit) as Array<Record<string, unknown>>;
      return rows.map((r) => ({
        rowid: Number(r.rowid),
        eventId: String(r.event_id),
        sessionId: String(r.session_id),
        agent: String(r.agent),
        turn: Number(r.turn),
        kind: String(r.kind),
        ts: String(r.ts),
        trust: String(r.trust),
      }));
    }

    const stmt = this.db.prepare(`
      SELECT m.rowid, m.event_id, m.session_id, m.agent, m.turn, m.kind, m.ts, m.trust
      FROM session_events_fts f
      JOIN events_meta m ON f.rowid = m.rowid
      WHERE session_events_fts MATCH ?
      ORDER BY f.rank
      LIMIT ?
    `);
    const rows = stmt.all(sanitized, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      rowid: Number(r.rowid),
      eventId: String(r.event_id),
      sessionId: String(r.session_id),
      agent: String(r.agent),
      turn: Number(r.turn),
      kind: String(r.kind),
      ts: String(r.ts),
      trust: String(r.trust),
    }));
  }

  getEventsAround(
    eventId: string,
    sessionId?: string,
    window = 3,
  ): Array<EventMetaRecord & { rowid: number }> {
    const metaStmt = sessionId
      ? this.db.prepare("SELECT rowid, * FROM events_meta WHERE event_id = ? AND session_id = ?")
      : this.db.prepare("SELECT rowid, * FROM events_meta WHERE event_id = ?");
    const target = (sessionId ? metaStmt.get(eventId, sessionId) : metaStmt.get(eventId)) as
      | Record<string, unknown>
      | undefined;
    if (!target) return [];

    const targetRowid = Number(target.rowid);
    const targetSession = String(target.session_id);

    const rangeStmt = this.db.prepare(`
      SELECT rowid, event_id, session_id, agent, turn, kind, ts, trust
      FROM events_meta
      WHERE session_id = ? AND rowid BETWEEN ? AND ?
      ORDER BY rowid ASC
    `);

    const rows = rangeStmt.all(targetSession, targetRowid - window, targetRowid + window) as Array<
      Record<string, unknown>
    >;

    return rows.map((r) => ({
      rowid: Number(r.rowid),
      eventId: String(r.event_id),
      sessionId: String(r.session_id),
      agent: String(r.agent),
      turn: Number(r.turn),
      kind: String(r.kind),
      ts: String(r.ts),
      trust: r.trust as EventMetaRecord["trust"],
    }));
  }

  private storedBody(rowid: number): string | undefined {
    const row = this.db.prepare("SELECT body FROM session_events_fts WHERE rowid = ?").get(rowid) as
      | { body?: string }
      | undefined;
    return row?.body;
  }

  searchRecall(options: SearchRecallOptions): { hits: RecallHitRecord[]; note?: string } {
    // 1. Around mode
    if (options.around) {
      const neighbors = this.getEventsAround(options.around, options.sessionId, 3);
      if (neighbors.length === 0) {
        return { hits: [], note: `Event '${options.around}' not found in index.` };
      }

      const hits: RecallHitRecord[] = neighbors.map((item) => {
        const body =
          options.resolveBody?.(item.eventId) ??
          this.storedBody(item.rowid) ??
          `[Event ${item.kind}: ${item.eventId}]`;
        const snippet = createHighlightSnippet(redactSecrets(body), options.query ?? "", 600);
        const isTarget = item.eventId === options.around;
        return {
          event: item.eventId,
          turn: item.turn,
          kind: item.kind,
          snippet,
          score: isTarget ? 1.0 : 0.8,
          trust: item.trust,
        };
      });

      return {
        hits,
        note: `Retrieved target event ${options.around} and ±3 neighboring context events.`,
      };
    }

    // 2. FTS5 full-text search mode
    const rawQuery = options.query?.trim() ?? "";
    if (!rawQuery) {
      return { hits: [] };
    }

    const sanitizedFts = sanitizeFts5Query(rawQuery);
    if (!sanitizedFts) {
      return { hits: [] };
    }

    const limit = Math.min(20, Math.max(1, options.limit ?? 10));
    const conditions: string[] = ["session_events_fts MATCH ?"];
    const params: (string | number)[] = [sanitizedFts];

    if (options.sessionId) {
      conditions.push("m.session_id = ?");
      params.push(options.sessionId);
    }

    if (options.kinds && options.kinds.length > 0) {
      const placeholders = options.kinds.map(() => "?").join(", ");
      conditions.push(`m.kind IN (${placeholders})`);
      params.push(...options.kinds);
    }

    const sql = `
      SELECT m.rowid, m.event_id, m.session_id, m.agent, m.turn, m.kind, m.ts, m.trust, f.rank
      FROM session_events_fts f
      JOIN events_meta m ON f.rowid = m.rowid
      WHERE ${conditions.join(" AND ")}
      ORDER BY f.rank
      LIMIT ?
    `;
    params.push(limit);

    try {
      const stmt = this.db.prepare(sql);
      const rows = stmt.all(...params) as Array<Record<string, unknown>>;

      const hits: RecallHitRecord[] = rows.map((r) => {
        const eventId = String(r.event_id);
        const body =
          options.resolveBody?.(eventId) ??
          this.storedBody(Number(r.rowid)) ??
          `[Event ${String(r.kind)}: ${eventId}]`;
        const snippet = createHighlightSnippet(redactSecrets(body), rawQuery, 600);
        // In FTS5 BM25, lower rank is better (negative float); convert to positive normalized relevance
        const rank = Number(r.rank ?? 0);
        const score = Math.round(Math.abs(rank) * 100) / 100;

        return {
          event: eventId,
          turn: Number(r.turn),
          kind: String(r.kind),
          snippet,
          score,
          trust: String(r.trust),
        };
      });

      return { hits };
    } catch (err) {
      return {
        hits: [],
        note: `FTS search failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  rebuildFromEvents(events: readonly RylowEvent[] | RylowEvent[], sessionId?: string): void {
    if (sessionId) {
      const rows = this.db
        .prepare("SELECT rowid FROM events_meta WHERE session_id = ?")
        .all(sessionId) as { rowid: number }[];
      const deleteFts = this.db.prepare("DELETE FROM session_events_fts WHERE rowid = ?");
      for (const r of rows) deleteFts.run(r.rowid);
      this.db.prepare("DELETE FROM events_meta WHERE session_id = ?").run(sessionId);
    } else {
      this.db.exec("DELETE FROM session_events_fts; DELETE FROM events_meta;");
    }

    let turn = 0;
    for (const evt of events) {
      if (evt.type === "turn.started") turn += 1;
      this.indexEvent(
        describeEventForIndex(evt, Math.max(1, turn), sessionId),
        extractEventBody(evt),
      );
    }
  }

  indexMemoryFact(fact: MemoryFactRecord): void {
    const stmt = this.db.prepare(`
      INSERT INTO memory_facts (id, project_id, text, kind, status, anchors, source, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        project_id=excluded.project_id,
        text=excluded.text,
        kind=excluded.kind,
        status=excluded.status,
        anchors=excluded.anchors,
        source=excluded.source,
        updated_at=excluded.updated_at
    `);

    stmt.run(
      fact.id,
      fact.projectId,
      fact.text,
      fact.kind,
      fact.status,
      fact.anchors,
      fact.source,
      fact.updatedAt,
    );
  }

  searchMemory(query: string, projectId: string): MemoryFactRecord[] {
    const sanitized = query.trim();
    if (!sanitized) return [];

    const stmt = this.db.prepare(`
      SELECT m.id, m.project_id, m.text, m.kind, m.status, m.anchors, m.source, m.updated_at
      FROM memory_fts f
      JOIN memory_facts m ON f.rowid = m.rowid
      WHERE memory_fts MATCH ? AND m.project_id = ?
      ORDER BY f.rank
    `);

    const rows = stmt.all(sanitized, projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      text: String(r.text),
      kind: r.kind as MemoryFactRecord["kind"],
      status: r.status as MemoryFactRecord["status"],
      anchors: String(r.anchors),
      source: String(r.source),
      updatedAt: String(r.updated_at),
    }));
  }

  indexCodeFile(
    file: CodeFileRecord,
    symbols: CodeSymbolRecord[] = [],
    edges: CodeEdgeRecord[] = [],
    body?: string,
  ): void {
    const fileStmt = this.db.prepare(`
      INSERT INTO code_files (project_id, path, mtime_ms, size, lang, hash)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_id, path) DO UPDATE SET
        mtime_ms=excluded.mtime_ms,
        size=excluded.size,
        lang=excluded.lang,
        hash=excluded.hash
    `);
    fileStmt.run(file.projectId, file.path, file.mtimeMs, file.size, file.lang, file.hash);

    const delSyms = this.db.prepare("DELETE FROM code_symbols WHERE project_id = ? AND path = ?");
    delSyms.run(file.projectId, file.path);

    const insSym = this.db.prepare(`
      INSERT INTO code_symbols (project_id, path, name, kind, line, signature)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const sym of symbols) {
      insSym.run(sym.projectId, sym.path, sym.name, sym.kind, sym.line, sym.signature ?? null);
    }

    const delEdges = this.db.prepare("DELETE FROM code_edges WHERE project_id = ? AND src = ?");
    delEdges.run(file.projectId, file.path);

    const insEdge = this.db.prepare(`
      INSERT INTO code_edges (project_id, src, dst, kind, weight)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const edge of edges) {
      insEdge.run(edge.projectId, edge.src, edge.dst, edge.kind, edge.weight);
    }

    if (body) {
      const insCodeFts = this.db.prepare(`
        INSERT INTO code_fts (path, start_line, body)
        VALUES (?, ?, ?)
      `);
      insCodeFts.run(file.path, 1, body);
    }
  }

  searchCode(query: string): CodeSearchResult[] {
    const sanitized = query.trim();
    if (!sanitized) return [];

    const stmt = this.db.prepare(`
      SELECT path, start_line, body
      FROM code_fts
      WHERE code_fts MATCH ?
      ORDER BY rank
      LIMIT 20
    `);

    const rows = stmt.all(sanitized) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      path: String(r.path),
      startLine: Number(r.start_line),
      body: String(r.body),
    }));
  }

  close(): void {
    this.db.close();
  }
}

/**
 * Sanitizes arbitrary user query terms into safe FTS5 query tokens.
 */
export function sanitizeFts5Query(rawQuery: string): string {
  const tokens = rawQuery
    .replace(/[^\p{L}\p{N}_]/gu, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);

  if (tokens.length === 0) return "";
  return tokens.map((t) => `"${t}"*`).join(" OR ");
}

/** Index row kind for an event type (matches the recall tool's kind filter). */
export function indexKindFor(type: RylowEvent["type"]): string {
  if (type === "user.message") return "user";
  if (type === "assistant.message" || type === "agent.completed") return "assistant";
  if (type.startsWith("tool.")) return "tool";
  if (type === "context.compacted") return "summary";
  if (type === "plan.updated") return "decision";
  return "event";
}

/**
 * Metadata row for an event. Tool output is untrusted data (it can carry
 * injected instructions), so those rows are marked and the recall tool wraps them.
 */
export function describeEventForIndex(
  evt: RylowEvent,
  turn: number,
  fallbackSessionId?: string,
): EventMetaRecord {
  const kind = indexKindFor(evt.type);
  return {
    eventId: evt.id,
    sessionId: evt.session || fallbackSessionId || "ses_unknown",
    agent: evt.agent || "main",
    turn,
    kind,
    ts: evt.ts,
    trust: kind === "tool" ? "untrusted" : "trusted",
  };
}

/**
 * Extracts searchable text body from any RylowEvent.
 */
export function extractEventBody(event: RylowEvent): string {
  switch (event.type) {
    case "user.message": {
      return event.data.text || ((event.data as Record<string, unknown>).message as string) || "";
    }
    case "assistant.message": {
      if (Array.isArray(event.data.content)) {
        return event.data.content
          .map((c: Record<string, unknown>) =>
            typeof c.text === "string" ? c.text : JSON.stringify(c),
          )
          .filter(Boolean)
          .join(" ");
      }
      return typeof event.data.content === "string"
        ? event.data.content
        : (JSON.stringify(event.data.content) ?? "");
    }
    case "tool.completed": {
      const anyData = event.data as Record<string, unknown>;
      const content = anyData.content ?? anyData.output;
      return typeof content === "string" ? content : (JSON.stringify(content) ?? "");
    }
    case "tool.failed": {
      return `${event.data.name} failed: ${event.data.error}`;
    }
    case "tool.cancelled": {
      return `${event.data.name} cancelled`;
    }
    case "turn.completed": {
      return `Turn ${event.data.turnId} completed: ${event.data.status}`;
    }
    case "agent.completed": {
      return event.data.summary ?? "";
    }
    case "context.compacted": {
      return `Compacted tier ${event.data.tier}: tokens before ${event.data.beforeTokens}, after ${event.data.afterTokens}. ${event.data.summaryArtifactId ?? ""}`;
    }
    case "plan.updated": {
      return JSON.stringify(event.data) ?? "";
    }
    default: {
      return JSON.stringify(event.data ?? {}) ?? "";
    }
  }
}

/**
 * Creates a bounded snippet (up to maxLength chars) around matched query terms with highlighting.
 */
export function createHighlightSnippet(body: string, query: string, maxLength = 600): string {
  if (!body) return "";
  if (!query) return body.slice(0, maxLength);

  const queryTerms = query
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/[^\p{L}\p{N}_-]/gu, ""))
    .filter((t) => t.length > 1);

  if (queryTerms.length === 0) {
    return body.slice(0, maxLength);
  }

  const lowerBody = body.toLowerCase();
  let firstIdx = -1;
  for (const term of queryTerms) {
    const idx = lowerBody.indexOf(term);
    if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) {
      firstIdx = idx;
    }
  }

  if (firstIdx === -1) {
    return body.slice(0, maxLength);
  }

  const start = Math.max(0, firstIdx - 60);
  const end = Math.min(body.length, start + maxLength);
  let snippet = body.slice(start, end);

  if (start > 0) snippet = `...${snippet}`;
  if (end < body.length) snippet = `${snippet}...`;

  for (const term of queryTerms) {
    try {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const reg = new RegExp(`(${escaped})`, "gi");
      snippet = snippet.replace(reg, "**$1**");
    } catch {
      // ignore regex escape issues
    }
  }

  return snippet;
}
