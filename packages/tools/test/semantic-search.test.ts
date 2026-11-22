import { describe, expect, it } from "vitest";
import {
  cosineSimilarity,
  deserializeVector,
  executeSemanticSearch,
  reciprocalRankFusion,
  SemanticVectorIndex,
  semanticSearchContract,
  serializeVector,
} from "../src/search/semantic.js";

describe("Optional Semantic Index & semantic_search Tool (M5-T11 / I2)", () => {
  describe("Vector Math & Utilities", () => {
    it("computes cosine similarity accurately", () => {
      const vecA = [1, 0, 0];
      const vecIdentical = [1, 0, 0];
      const vecOrthogonal = [0, 1, 0];
      const vecOpposite = [-1, 0, 0];

      expect(cosineSimilarity(vecA, vecIdentical)).toBeCloseTo(1.0);
      expect(cosineSimilarity(vecA, vecOrthogonal)).toBeCloseTo(0.0);
      expect(cosineSimilarity(vecA, vecOpposite)).toBeCloseTo(-1.0);
    });

    it("serializes and deserializes float vectors without loss", () => {
      const original = [0.12345, -0.6789, 0.9999, 0.0];
      const buf = serializeVector(original);
      const restored = deserializeVector(buf);

      expect(restored.length).toBe(original.length);
      for (let i = 0; i < original.length; i++) {
        expect(restored[i]).toBeCloseTo(original[i] as number, 4);
      }
    });

    it("computes reciprocal rank fusion across rankings", () => {
      const vectorRanks = new Map<string, number>([
        ["chunkA", 1],
        ["chunkB", 2],
      ]);
      const bm25Ranks = new Map<string, number>([
        ["chunkB", 1],
        ["chunkC", 2],
      ]);

      const fused = reciprocalRankFusion(vectorRanks, bm25Ranks, 60);

      // chunkB appears in both (rank 2 and rank 1), so it should have highest RRF score
      const scoreA = fused.get("chunkA") ?? 0;
      const scoreB = fused.get("chunkB") ?? 0;
      const scoreC = fused.get("chunkC") ?? 0;

      expect(scoreB).toBeGreaterThan(scoreA);
      expect(scoreB).toBeGreaterThan(scoreC);
    });
  });

  describe("SemanticVectorIndex (SQLite + Chunks + FTS5)", () => {
    it("indexes files incrementally and skips re-indexing unchanged content", async () => {
      const index = new SemanticVectorIndex();
      try {
        const fakeEmbedFn = async (_text: string) => [0.1, 0.2, 0.3, 0.4];

        const content = [
          "// Auth service",
          "export function verifyToken(token: string) {",
          "  return jwt.verify(token);",
          "}",
        ].join("\n");

        const indexedCount = await index.indexFile("src/auth.ts", content, fakeEmbedFn);
        expect(indexedCount).toBe(1);

        // Same content -> 0 chunks indexed (hash match)
        const reindexCount = await index.indexFile("src/auth.ts", content, fakeEmbedFn);
        expect(reindexCount).toBe(0);
      } finally {
        index.close();
      }
    });

    it("performs hybrid vector search when embed query function is provided", async () => {
      const index = new SemanticVectorIndex();
      try {
        // Embed fn based on keyword presence
        const embedFn = async (text: string) => {
          if (text.includes("jwt") || text.includes("token")) {
            return [1.0, 0.0, 0.0];
          }
          return [0.0, 1.0, 0.0];
        };

        await index.indexFile(
          "src/jwt.ts",
          "function decode(token: string) { return jwt.verify(token); }",
          embedFn,
        );

        await index.indexFile(
          "src/math.ts",
          "function add(a: number, b: number) { return a + b; }",
          embedFn,
        );

        const searchRes = await index.search("verify authentication token", {
          embedQueryFn: async () => [1.0, 0.0, 0.0],
          k: 5,
        });

        expect(searchRes.engine).toBe("vector");
        expect(searchRes.hits.length).toBeGreaterThan(0);
        expect(searchRes.hits[0]?.path).toBe("src/jwt.ts");
      } finally {
        index.close();
      }
    });
  });

  describe("executeSemanticSearch Tool", () => {
    it("contract declares R0 risk and concurrencySafe: true", () => {
      expect(semanticSearchContract.risk).toBe("R0");
      expect(semanticSearchContract.concurrencySafe).toBe(true);
      expect(semanticSearchContract.name).toBe("semantic_search");
    });

    it("enforces workspace jail against path traversal", async () => {
      const res = await executeSemanticSearch(
        { query: "password", path: "../../../etc/passwd" },
        process.cwd(),
      );
      expect(res.ok).toBe(false);
      expect(res.error).toContain("resolves outside workspace root");
    });

    it("defaults to transparent BM25 keyword search when semanticIndex is disabled", async () => {
      const index = new SemanticVectorIndex();
      try {
        await index.indexFile(
          "src/auth.ts",
          "export function checkUserPermissions() { return true; } // verify permissions",
          async () => [0, 0],
        );

        const res = await executeSemanticSearch({ query: "permissions" }, process.cwd(), {
          index,
          enabled: false, // default off
        });

        expect(res.ok).toBe(true);
        expect(res.data?.engine).toBe("bm25");
        expect(res.data?.note).toContain("disabled by default");
        expect(res.data?.hits.length).toBeGreaterThan(0);
        expect(res.data?.hits[0]?.path).toBe("src/auth.ts");
      } finally {
        index.close();
      }
    });

    it("executes hybrid vector search when semanticIndex is enabled with embeddings", async () => {
      const index = new SemanticVectorIndex();
      try {
        await index.indexFile(
          "src/auth.ts",
          "export function checkUserPermissions() { return true; }",
          async () => [1, 0],
        );

        const res = await executeSemanticSearch({ query: "check permissions" }, process.cwd(), {
          index,
          enabled: true,
          embedQueryFn: async () => [1, 0],
        });

        expect(res.ok).toBe(true);
        expect(res.data?.engine).toBe("vector");
        expect(res.data?.hits.length).toBeGreaterThan(0);
        expect(res.data?.note).toContain("Hybrid vector + BM25");
      } finally {
        index.close();
      }
    });
  });
});
