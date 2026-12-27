import * as crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { resolveInJail } from "@rylow/sandbox";
import { z } from "zod";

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

/**
 * Computes cosine similarity between two float vectors.
 */
export function cosineSimilarity(a: Float32Array | number[], b: Float32Array | number[]): number {
  if (a.length !== b.length || a.length === 0) {
    return 0;
  }

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    const valA = a[i] ?? 0;
    const valB = b[i] ?? 0;
    dot += valA * valB;
    normA += valA * valA;
    normB += valB * valB;
  }

  if (normA === 0 || normB === 0) {
    return 0;
  }

  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Serializes a number array or Float32Array to Buffer for SQLite BLOB storage.
 */
export function serializeVector(vec: number[] | Float32Array): Buffer {
  const floatArr = vec instanceof Float32Array ? vec : new Float32Array(vec);
  return Buffer.from(floatArr.buffer, floatArr.byteOffset, floatArr.byteLength);
}

/**
 * Deserializes a Buffer from SQLite BLOB to Float32Array.
 */
export function deserializeVector(buf: Uint8Array | Buffer): Float32Array {
  const nodeBuf = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return new Float32Array(
    nodeBuf.buffer,
    nodeBuf.byteOffset,
    nodeBuf.byteLength / Float32Array.BYTES_PER_ELEMENT,
  );
}

/**
 * Reciprocal Rank Fusion (RRF) for combining vector rankings and BM25 rankings.
 * Formula: RRF_score(d) = sum(1 / (k + rank_i(d))) where k defaults to 60.
 */
export function reciprocalRankFusion(
  vectorRanks: Map<string, number>,
  bm25Ranks: Map<string, number>,
  k = 60,
): Map<string, number> {
  const fusedScores = new Map<string, number>();

  const allDocIds = new Set([...vectorRanks.keys(), ...bm25Ranks.keys()]);
  for (const docId of allDocIds) {
    let score = 0;
    const vecRank = vectorRanks.get(docId);
    if (vecRank !== undefined) {
      score += 1 / (k + vecRank);
    }
    const bmRank = bm25Ranks.get(docId);
    if (bmRank !== undefined) {
      score += 1 / (k + bmRank);
    }
    fusedScores.set(docId, score);
  }

  return fusedScores;
}

export interface CodeChunk {
  id: string;
  path: string;
  startLine: number;
  endLine: number;
  hash: string;
  content: string;
  embedding: Float32Array;
}

export interface SemanticSearchHit {
  path: string;
  startLine: number;
  endLine: number;
  score: number;
  snippet: string;
}

/**
 * SQLite-backed Semantic Vector & BM25 Hybrid Index.
 * Normative reference: docs/blueprint/agent/CONTEXT_ENGINEERING.md §2, §6
 */
/**
 * FTS5 MATCH text from a free-text query: each word is quoted (so NOT, OR, NEAR and
 * punctuation are plain words) and the words are ORed, so a natural-language question
 * still finds chunks that hold some of its terms. Non-ASCII words are kept.
 */
export function ftsMatchQuery(query: string): string {
  const terms = query.match(/[\p{L}\p{N}_]+/gu) ?? [];
  return [...new Set(terms)]
    .slice(0, 32)
    .map((t) => `"${t}"`)
    .join(" OR ");
}

/** Workspace-relative POSIX form of a path filter ('./src/' becomes 'src'). */
function normalizePathFilter(p: string | undefined): string | undefined {
  if (!p) return undefined;
  const norm = p
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/\/+$/, "");
  return norm === "" || norm === "." ? undefined : norm;
}

/** SQL params for "this file or anything under this directory" (not 'src2/'). */
function pathPrefixClause(dir: string): { params: string[] } {
  const escaped = dir.replace(/[!%_]/g, (c) => `!${c}`);
  return { params: [dir, `${escaped}/%`] };
}

export class SemanticVectorIndex {
  private readonly db: DatabaseSync;

  constructor(location: string = ":memory:") {
    this.db = openDatabase(location);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS code_chunks (
        id TEXT PRIMARY KEY,
        path TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        hash TEXT NOT NULL,
        content TEXT NOT NULL,
        embedding BLOB
      );
      CREATE INDEX IF NOT EXISTS idx_chunks_path ON code_chunks(path);

      CREATE VIRTUAL TABLE IF NOT EXISTS code_fts USING fts5(
        chunk_id UNINDEXED,
        path,
        content,
        tokenize='unicode61 remove_diacritics 2'
      );
    `);
  }

  /**
   * Indexes a code file by breaking it into ~50 line overlapping chunks and embedding them.
   */
  async indexFile(
    relativePath: string,
    content: string,
    embedFn: (text: string) => Promise<number[]>,
  ): Promise<number> {
    const normPath = relativePath.replace(/\\/g, "/");
    const fileHash = crypto.createHash("sha256").update(content).digest("hex");

    // Check if file is already indexed with identical hash
    const checkStmt = this.db.prepare("SELECT hash FROM code_chunks WHERE path = ? LIMIT 1");
    const existing = checkStmt.get(normPath) as { hash: string } | undefined;
    if (existing?.hash === fileHash) {
      return 0; // up-to-date
    }

    // Remove old chunks for this path
    this.deleteFile(normPath);

    const lines = content.split(/\r?\n/);
    if (lines.length === 0 || content.trim().length === 0) {
      return 0;
    }

    const chunkSize = 50;
    const overlap = 10;
    let chunkCount = 0;

    const insertChunkStmt = this.db.prepare(`
      INSERT INTO code_chunks (id, path, start_line, end_line, hash, content, embedding)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const insertFtsStmt = this.db.prepare(`
      INSERT INTO code_fts (chunk_id, path, content)
      VALUES (?, ?, ?)
    `);

    for (let i = 0; i < lines.length; i += chunkSize - overlap) {
      const chunkLines = lines.slice(i, i + chunkSize);
      if (chunkLines.length === 0) break;

      const startLine = i + 1;
      const endLine = i + chunkLines.length;
      const chunkText = chunkLines.join("\n");
      const chunkId = `${normPath}#L${startLine}-L${endLine}`;

      // Generate embedding vector
      const vector = await embedFn(chunkText);
      const serialized = vector.length > 0 ? serializeVector(vector) : null;

      insertChunkStmt.run(chunkId, normPath, startLine, endLine, fileHash, chunkText, serialized);
      insertFtsStmt.run(chunkId, normPath, chunkText);
      chunkCount++;
    }

    return chunkCount;
  }

  deleteFile(relativePath: string): void {
    const normPath = relativePath.replace(/\\/g, "/");
    this.db.prepare("DELETE FROM code_chunks WHERE path = ?").run(normPath);
    this.db.prepare("DELETE FROM code_fts WHERE path = ?").run(normPath);
  }

  /**
   * Searches the hybrid index using reciprocal rank fusion of vector cosine similarity and BM25.
   */
  async search(
    query: string,
    options: {
      k?: number | undefined;
      path?: string | undefined;
      embedQueryFn?: ((q: string) => Promise<number[]>) | undefined;
    } = {},
  ): Promise<{ engine: "vector" | "bm25"; hits: SemanticSearchHit[] }> {
    const k = Math.min(50, Math.max(1, options.k ?? 10));
    const filterPath = normalizePathFilter(options.path);
    const pathMatch = filterPath ? pathPrefixClause(filterPath) : undefined;

    // Check chunk count
    const countRow = this.db.prepare("SELECT count(*) as c FROM code_chunks").get() as {
      c: number;
    };
    const totalChunks = countRow?.c ?? 0;

    if (totalChunks === 0) {
      return { engine: "bm25", hits: [] };
    }

    // 1. If embedding query function is provided, run vector cosine search
    if (options.embedQueryFn) {
      const queryVec = await options.embedQueryFn(query);

      // Load all candidate chunks
      let rows: Array<{
        id: string;
        path: string;
        start_line: number;
        end_line: number;
        content: string;
        embedding: Buffer | null;
      }>;

      if (filterPath) {
        rows = this.db
          .prepare(
            "SELECT id, path, start_line, end_line, content, embedding FROM code_chunks WHERE (path = ? OR path LIKE ? ESCAPE '!')",
          )
          .all(...(pathMatch?.params ?? [])) as typeof rows;
      } else {
        rows = this.db
          .prepare("SELECT id, path, start_line, end_line, content, embedding FROM code_chunks")
          .all() as typeof rows;
      }

      // Compute cosine similarity for each chunk
      const scoredVector: Array<{ row: (typeof rows)[0]; score: number }> = [];
      for (const row of rows) {
        const chunkVec = row.embedding ? deserializeVector(row.embedding) : new Float32Array(0);
        const sim = cosineSimilarity(queryVec, chunkVec);
        scoredVector.push({ row, score: sim });
      }

      scoredVector.sort((a, b) => b.score - a.score);

      // Build vector rank map: chunkId -> rank (1-based)
      const vectorRanks = new Map<string, number>();
      for (let i = 0; i < scoredVector.length; i++) {
        const item = scoredVector[i];
        if (item) {
          vectorRanks.set(item.row.id, i + 1);
        }
      }

      // Run BM25 search over code_fts
      const bm25Ranks = new Map<string, number>();
      try {
        const ftsQuery = ftsMatchQuery(query);
        if (ftsQuery.length > 0) {
          const ftsRows = this.db
            .prepare(
              "SELECT chunk_id, bm25(code_fts) as rank_score FROM code_fts WHERE code_fts MATCH ? ORDER BY rank_score LIMIT ?",
            )
            .all(ftsQuery, k * 2) as Array<{ chunk_id: string; rank_score: number }>;

          for (let i = 0; i < ftsRows.length; i++) {
            const ftsItem = ftsRows[i];
            if (ftsItem) {
              bm25Ranks.set(ftsItem.chunk_id, i + 1);
            }
          }
        }
      } catch {
        // BM25 query syntax fallback
      }

      // Fuse scores using Reciprocal Rank Fusion (k=60)
      const fused = reciprocalRankFusion(vectorRanks, bm25Ranks, 60);

      // Map docId back to chunk
      const chunkMap = new Map(rows.map((r) => [r.id, r]));
      const sortedHits = Array.from(fused.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, k);

      const hits: SemanticSearchHit[] = [];
      for (const [id, rrfScore] of sortedHits) {
        const chunk = chunkMap.get(id);
        if (chunk) {
          hits.push({
            path: chunk.path,
            startLine: chunk.start_line,
            endLine: chunk.end_line,
            score: Number(rrfScore.toFixed(5)),
            snippet: chunk.content.slice(0, 300),
          });
        }
      }

      return { engine: "vector", hits };
    }

    // 2. Fallback BM25 search when no embedding function is provided
    try {
      const cleanQ = ftsMatchQuery(query);
      if (cleanQ.length === 0) {
        return { engine: "bm25", hits: [] };
      }

      const sql = filterPath
        ? `
          SELECT c.path, c.start_line, c.end_line, c.content, bm25(code_fts) as rank
          FROM code_fts
          JOIN code_chunks c ON c.id = code_fts.chunk_id
          WHERE code_fts MATCH ? AND (c.path = ? OR c.path LIKE ? ESCAPE '!')
          ORDER BY rank
          LIMIT ?
        `
        : `
          SELECT c.path, c.start_line, c.end_line, c.content, bm25(code_fts) as rank
          FROM code_fts
          JOIN code_chunks c ON c.id = code_fts.chunk_id
          WHERE code_fts MATCH ?
          ORDER BY rank
          LIMIT ?
        `;

      const params = pathMatch ? [cleanQ, ...pathMatch.params, k] : [cleanQ, k];
      const ftsRows = this.db.prepare(sql).all(...params) as Array<{
        path: string;
        start_line: number;
        end_line: number;
        content: string;
        rank: number;
      }>;

      const hits: SemanticSearchHit[] = ftsRows.map((r) => ({
        path: r.path,
        startLine: r.start_line,
        endLine: r.end_line,
        score: Number((-r.rank).toFixed(4)),
        snippet: r.content.slice(0, 300),
      }));

      return { engine: "bm25", hits };
    } catch {
      return { engine: "bm25", hits: [] };
    }
  }

  close(): void {
    this.db.close();
  }
}

// Global or per-workspace index cache
const workspaceIndices = new Map<string, SemanticVectorIndex>();

export function getOrCreateSemanticIndex(workspaceRoot: string): SemanticVectorIndex {
  let index = workspaceIndices.get(workspaceRoot);
  if (!index) {
    index = new SemanticVectorIndex();
    workspaceIndices.set(workspaceRoot, index);
  }
  return index;
}

export const semanticSearchInputSchema = z.object({
  query: z.string().min(1).max(1000),
  path: z.string().optional(),
  k: z.number().int().min(1).max(50).default(10),
});
export type SemanticSearchInput = z.infer<typeof semanticSearchInputSchema>;

export const semanticSearchHitSchema = z.object({
  path: z.string(),
  startLine: z.number().int(),
  endLine: z.number().int(),
  score: z.number(),
  snippet: z.string(),
});
export type SemanticSearchHitType = z.infer<typeof semanticSearchHitSchema>;

export const semanticSearchOutputSchema = z.object({
  engine: z.enum(["vector", "bm25"]),
  hits: z.array(semanticSearchHitSchema),
  note: z.string().optional(),
});
export type SemanticSearchOutput = z.infer<typeof semanticSearchOutputSchema>;

export const semanticSearchContract: ToolContract<SemanticSearchInput, SemanticSearchOutput> =
  defineToolContract({
    name: "semantic_search",
    description:
      "Searches the repository using semantic vector embeddings and reciprocal rank fusion with BM25. Transparently falls back to BM25 when vector index is disabled or empty.",
    inputSchema: semanticSearchInputSchema,
    outputSchema: semanticSearchOutputSchema,
    risk: "R0",
    concurrencySafe: true,
  });

/**
 * Executes the `semantic_search` tool.
 * Normative reference: CANONICAL_SPEC §7, TOOLS.md §4.7, CONTEXT_ENGINEERING §2
 */
export async function executeSemanticSearch(
  input: SemanticSearchInput,
  workspaceRoot: string,
  options: {
    index?: SemanticVectorIndex | undefined;
    embedQueryFn?: ((q: string) => Promise<number[]>) | undefined;
    enabled?: boolean | undefined;
  } = {},
): Promise<ToolExecutionResult<SemanticSearchOutput>> {
  // Validate path jail if path argument is supplied
  if (input.path) {
    const jailCheck = resolveInJail(input.path, { workspaceRoot });
    if (!jailCheck.valid || !jailCheck.inJail) {
      return {
        ok: false,
        error: `Path traversal rejected: '${input.path}' resolves outside workspace root.`,
      };
    }
  }

  const isEnabled = options.enabled ?? false;
  const index = options.index ?? getOrCreateSemanticIndex(workspaceRoot);

  if (!isEnabled) {
    // When disabled, transparently return BM25 search
    const searchRes = await index.search(input.query, {
      k: input.k,
      path: input.path,
    });

    return {
      ok: true,
      data: {
        engine: "bm25",
        hits: searchRes.hits,
        note: "Semantic vector index is disabled by default (context.semanticIndex.enabled = false). Showing BM25 keyword matches.",
      },
    };
  }

  // When enabled, execute vector + RRF search
  const searchRes = await index.search(input.query, {
    k: input.k,
    path: input.path,
    embedQueryFn: options.embedQueryFn,
  });

  return {
    ok: true,
    data: {
      engine: searchRes.engine,
      hits: searchRes.hits,
      note:
        searchRes.engine === "vector"
          ? "Hybrid vector + BM25 reciprocal rank fusion (k=60)."
          : "BM25 keyword search.",
    },
  };
}
