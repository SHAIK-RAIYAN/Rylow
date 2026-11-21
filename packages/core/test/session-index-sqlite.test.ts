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
});
