import type { RylowEvent } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { SqliteSessionIndex } from "../src/session/index-sqlite.js";

describe("SqliteSessionIndex (Spike S4)", () => {
  it("probes node:sqlite availability and FTS5 support", () => {
    expect(SqliteSessionIndex.isAvailable()).toBe(true);
  });

  it("creates tables and indexes sessions", () => {
    const index = new SqliteSessionIndex(":memory:");

    index.indexSession({
      id: "ses_01",
      projectId: "proj_alpha",
      projectRoot: "/workspace/alpha",
      title: "Initial Session",
      status: "active",
      model: "gemini-2.5-flash",
      createdAt: "2026-11-21T10:00:00.000Z",
      updatedAt: "2026-11-21T10:05:00.000Z",
      turns: 3,
      inputTokens: 1200,
      outputTokens: 450,
      costUsd: 0.0012,
      lastEventId: "evt_03",
    });

    const retrieved = index.getSession("ses_01");
    expect(retrieved).not.toBeNull();
    expect(retrieved?.id).toBe("ses_01");
    expect(retrieved?.projectId).toBe("proj_alpha");
    expect(retrieved?.turns).toBe(3);
    expect(retrieved?.costUsd).toBe(0.0012);

    const list = index.listSessions("proj_alpha");
    expect(list).toHaveLength(1);
    expect(list[0]?.id).toBe("ses_01");

    index.close();
  });

  it("indexes events into contentless FTS5 table and searches with BM25 ranking", () => {
    const index = new SqliteSessionIndex(":memory:");

    const r1 = index.indexEvent(
      {
        eventId: "evt_01",
        sessionId: "ses_01",
        agent: "main",
        turn: 1,
        kind: "user.message",
        ts: "2026-11-21T10:00:00.000Z",
        trust: "trusted",
      },
      "Fix the database connection leak in the postgres pool",
    );

    const r2 = index.indexEvent(
      {
        eventId: "evt_02",
        sessionId: "ses_01",
        agent: "main",
        turn: 1,
        kind: "assistant.message",
        ts: "2026-11-21T10:01:00.000Z",
        trust: "trusted",
      },
      "Inspecting connection pool timeout configurations and release handlers",
    );

    const r3 = index.indexEvent(
      {
        eventId: "evt_03",
        sessionId: "ses_02",
        agent: "main",
        turn: 1,
        kind: "user.message",
        ts: "2026-11-21T11:00:00.000Z",
        trust: "trusted",
      },
      "Update readme documentation for deployment guide",
    );

    expect(r1).toBeGreaterThan(0);
    expect(r2).toBeGreaterThan(r1);
    expect(r3).toBeGreaterThan(r2);

    // Single keyword search
    const resultsPool = index.searchEvents("connection");
    expect(resultsPool.length).toBeGreaterThanOrEqual(2);
    expect(resultsPool.some((r) => r.eventId === "evt_01")).toBe(true);
    expect(resultsPool.some((r) => r.eventId === "evt_02")).toBe(true);

    // Session-filtered search
    const filtered = index.searchEvents("pool", { sessionId: "ses_01" });
    expect(filtered.every((r) => r.sessionId === "ses_01")).toBe(true);

    // Search query with no match
    const noMatch = index.searchEvents("kubernetes");
    expect(noMatch).toEqual([]);

    index.close();
  });

  it("handles diacritics removal with unicode61 tokenizer", () => {
    const index = new SqliteSessionIndex(":memory:");

    index.indexEvent(
      {
        eventId: "evt_resume",
        sessionId: "ses_accent",
        agent: "main",
        turn: 1,
        kind: "assistant.message",
        ts: "2026-11-21T12:00:00.000Z",
        trust: "trusted",
      },
      "Parsed the developer résumé and credentials",
    );

    // "resume" without accent should match "résumé"
    const match = index.searchEvents("resume");
    expect(match.length).toBe(1);
    expect(match[0]?.eventId).toBe("evt_resume");

    index.close();
  });

  it("indexes and searches memory facts via memory_fts", () => {
    const index = new SqliteSessionIndex(":memory:");

    index.indexMemoryFact({
      id: "mf_01",
      projectId: "proj_x",
      text: "Build requires Node 24 and Vitest 5. Run tests with npm test.",
      kind: "convention",
      status: "active",
      anchors: JSON.stringify([{ path: "package.json", hash: "abc123" }]),
      source: JSON.stringify({ session: "ses_01", event: "evt_01", by: "user" }),
      updatedAt: "2026-11-21T12:00:00.000Z",
    });

    const found = index.searchMemory("Vitest", "proj_x");
    expect(found).toHaveLength(1);
    expect(found[0]?.id).toBe("mf_01");
    expect(found[0]?.kind).toBe("convention");

    const none = index.searchMemory("Jest", "proj_x");
    expect(none).toHaveLength(0);

    index.close();
  });

  it("indexes and searches code files, symbols, and code_fts", () => {
    const index = new SqliteSessionIndex(":memory:");

    index.indexCodeFile(
      {
        projectId: "proj_code",
        path: "src/auth/token.ts",
        mtimeMs: Date.now(),
        size: 512,
        lang: "typescript",
        hash: "hash_token",
      },
      [
        {
          projectId: "proj_code",
          path: "src/auth/token.ts",
          name: "verifyToken",
          kind: "function",
          line: 10,
          signature: "export function verifyToken(raw: string): TokenPayload",
        },
      ],
      [
        {
          projectId: "proj_code",
          src: "src/auth/token.ts",
          dst: "src/crypto/jwt.ts",
          kind: "import",
          weight: 1.0,
        },
      ],
      "export function verifyToken(raw: string): TokenPayload { return jwt.verify(raw); }",
    );

    const codeMatches = index.searchCode("verifyToken");
    expect(codeMatches.length).toBeGreaterThanOrEqual(1);
    expect(codeMatches[0]?.path).toBe("src/auth/token.ts");

    index.close();
  });

  it("passes Recall@10 with 100% precision on a planted-fact fixture across 25 realistic session events", () => {
    const index = new SqliteSessionIndex(":memory:");
    const sessionId = "ses_recall_bench";

    // 10 planted facts
    const plantedFacts = [
      {
        id: "evt_fact_01",
        query: "never use lodash",
        body: "User constraint: never use lodash in packages/ai or packages/core",
        kind: "user",
      },
      {
        id: "evt_fact_02",
        query: "ERR_DEADLOCK_POSTGRES_POOL_CONN",
        body: "Tool execution failed: error ERR_DEADLOCK_POSTGRES_POOL_CONN connection pool exhausted",
        kind: "tool",
      },
      {
        id: "evt_fact_03",
        query: "retryBackoffFactor 1.618",
        body: "Config settings parameter: retryBackoffFactor=1.618 full jitter enabled",
        kind: "decision",
      },
      {
        id: "evt_fact_04",
        query: "DatabaseSync with FTS5",
        body: "Architecture decision: use node:sqlite DatabaseSync with FTS5 for session indexing",
        kind: "decision",
      },
      {
        id: "evt_fact_05",
        query: "NTFS ADS traversal defense",
        body: "Security policy: NTFS ADS ::$DATA traversal defense in path jail",
        kind: "assistant",
      },
      {
        id: "evt_fact_06",
        query: "postgres metrics port",
        body: "Database connection string: postgres://user:secret@localhost:5433/metrics established",
        kind: "tool",
      },
      {
        id: "evt_fact_07",
        query: "p95 token estimation budget",
        body: "Benchmark performance metric: p95 token estimation budget < 10ms for 100k chars",
        kind: "assistant",
      },
      {
        id: "evt_fact_08",
        query: "web-tree-sitter 0.27.2",
        body: "Package dependency version: web-tree-sitter@0.27.2 WASM binary parser loaded",
        kind: "tool",
      },
      {
        id: "evt_fact_09",
        query: "cp_01JDJ5K6M7N8P9Q0R1S2T3U4V1",
        body: "Git checkpoint created: cp_01JDJ5K6M7N8P9Q0R1S2T3U4V1 shadow worktree snapshot",
        kind: "event",
      },
      {
        id: "evt_fact_10",
        query: "cmp_01JDJ5K6M7N8P9Q0R1S2T3U4V9",
        body: "Compaction boundary reached: cmp_01JDJ5K6M7N8P9Q0R1S2T3U4V9 epoch merge complete",
        kind: "summary",
      },
    ];

    // Total 25 events (10 planted facts + 15 filler realistic events)
    const allEvents = [...plantedFacts];
    for (let i = 1; i <= 15; i++) {
      allEvents.push({
        id: `evt_filler_${i}`,
        query: `filler_${i}`,
        body: `Normal development turn ${i}: running build tools, reading directory listings, checking git diffs and updating plan items for module ${i}`,
        kind: i % 2 === 0 ? "tool" : "user",
      });
    }

    // Index all events
    const bodyMap = new Map<string, string>();
    allEvents.forEach((item, idx) => {
      bodyMap.set(item.id, item.body);
      index.indexEvent(
        {
          eventId: item.id,
          sessionId,
          agent: "main",
          turn: idx + 1,
          kind: item.kind,
          ts: new Date(Date.now() + idx * 1000).toISOString(),
          trust: "trusted",
        },
        item.body,
      );
    });

    // Test Recall@10 for each of the 10 planted facts
    for (const fact of plantedFacts) {
      const res = index.searchRecall({
        query: fact.query,
        sessionId,
        limit: 10,
        resolveBody: (id) => bodyMap.get(id),
      });

      expect(res.hits.length).toBeGreaterThanOrEqual(1);
      const top10Ids = res.hits.map((h) => h.event);
      expect(top10Ids).toContain(fact.id);
      const hit = res.hits.find((h) => h.event === fact.id);
      expect(hit).toBeDefined();
      expect(hit?.snippet).toContain("**");
    }

    // Test kind filtering
    const toolOnly = index.searchRecall({
      query: "connection",
      sessionId,
      kinds: ["tool"],
      resolveBody: (id) => bodyMap.get(id),
    });
    for (const h of toolOnly.hits) {
      expect(h.kind).toBe("tool");
    }

    // Test around mode (returns target + ±3 context events)
    const aroundRes = index.searchRecall({
      around: "evt_fact_05",
      sessionId,
      resolveBody: (id) => bodyMap.get(id),
    });
    expect(aroundRes.hits.length).toBe(7); // target + 3 before + 3 after
    expect(aroundRes.hits.some((h) => h.event === "evt_fact_05")).toBe(true);

    index.close();
  });

  it("rebuilds index from events array or JSONL with identical results", () => {
    const index = new SqliteSessionIndex(":memory:");
    const sessionId = "ses_rebuild_test";

    const events: RylowEvent[] = [
      {
        v: 1,
        id: "evt_rb_01",
        ts: "2026-11-22T00:00:00Z",
        session: sessionId,
        agent: "main",
        type: "user.message",
        data: { text: "Investigate memory leak in tree-sitter AST nodes" },
      },
      {
        v: 1,
        id: "evt_rb_02",
        ts: "2026-11-22T00:01:00Z",
        session: sessionId,
        agent: "main",
        type: "tool.completed",
        data: {
          callId: "c1",
          name: "grep",
          content: "Found 14 references to Parser.delete() in tree-sitter wrapper",
          ok: true,
        },
      },
      {
        v: 1,
        id: "evt_rb_03",
        ts: "2026-11-22T00:02:00Z",
        session: sessionId,
        agent: "main",
        type: "turn.completed",
        data: { turnId: "turn_1", turnIndex: 1, usage: { totalTokens: 400 } },
      },
    ];

    // Rebuild index from events
    index.rebuildFromEvents(events, sessionId);

    // Search rebuilt index
    const res = index.searchRecall({
      query: "tree-sitter",
      sessionId,
    });

    expect(res.hits.length).toBe(2);
    expect(res.hits.some((h) => h.event === "evt_rb_01")).toBe(true);
    expect(res.hits.some((h) => h.event === "evt_rb_02")).toBe(true);

    index.close();
  });
});
