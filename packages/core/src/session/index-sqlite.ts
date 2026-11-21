import { DatabaseSync } from "node:sqlite";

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
    this.db = new DatabaseSync(location);
    this.initSchema(location !== ":memory:");
  }

  static isAvailable(): boolean {
    try {
      const testDb = new DatabaseSync(":memory:");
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
    this.db.exec("PRAGMA user_version = 1;");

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
        content='',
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

  indexEvent(meta: EventMetaRecord, body: string): number {
    const insertMeta = this.db.prepare(`
      INSERT INTO events_meta (event_id, session_id, agent, turn, kind, ts, trust)
      VALUES (?, ?, ?, ?, ?, ?, ?)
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

    const rowid = Number(result.lastInsertRowid);

    const insertFts = this.db.prepare(`
      INSERT INTO session_events_fts (rowid, body)
      VALUES (?, ?)
    `);
    insertFts.run(rowid, body);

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
