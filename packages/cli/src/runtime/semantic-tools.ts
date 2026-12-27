import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type ToolRegistry, walkWorkspaceFiles } from "@rylow/core";
import type { Settings } from "@rylow/protocol";
import {
  executeSemanticSearch,
  type SemanticSearchOutput,
  SemanticVectorIndex,
  semanticSearchContract,
} from "@rylow/tools";
import type { EmbedFn } from "./embeddings.js";

export interface SemanticToolsOptions {
  registry: ToolRegistry;
  settings: Settings;
  workspaceRoot: string;
  /** Embeddings for the configured provider; undefined means BM25-only. */
  embed?: EmbedFn | undefined;
  /** Max files indexed in the background. */
  maxFiles?: number | undefined;
}

export interface SemanticHandle {
  /** Resolves when the background build has finished (success or failure). */
  ready: Promise<void>;
  dispose(): Promise<void>;
}

/** Text file extensions worth indexing (code and docs). */
const INDEXABLE =
  /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|c|h|cpp|hpp|cs|rb|php|swift|md|json|ya?ml|toml|sh|sql|css|html)$/i;

/**
 * Registers semantic_search only when context.semanticIndex.enabled is true
 * (it is off by default). The index builds in the background after startup;
 * until it is ready, or when no embeddings provider works, the tool answers
 * with BM25 keyword results and a note that says so.
 */
export function registerSemanticSearch(opts: SemanticToolsOptions): SemanticHandle | undefined {
  const cfg = opts.settings.context.semanticIndex;
  if (cfg.enabled !== true) return undefined;

  const index = new SemanticVectorIndex();
  const ac = new AbortController();
  const state = {
    building: true,
    indexed: 0,
    total: 0,
    /** Why vectors are unavailable (no provider, or the provider failed). */
    vectorNote: opts.embed
      ? undefined
      : "No embeddings provider is configured (context.semanticIndex.provider); BM25 keyword search only.",
    disposed: false,
    /** Consecutive embeddings failures; one transient error must not end vector search. */
    failures: 0,
  };
  const MAX_EMBED_FAILURES = 3;

  // Chunks are always indexed (for BM25); vectors are real or empty, never invented.
  const embedForIndex = async (text: string): Promise<number[]> => {
    if (!opts.embed || state.vectorNote || state.disposed || ac.signal.aborted) return [];
    try {
      const v = await opts.embed(text);
      state.failures = 0;
      return v;
    } catch (err) {
      state.failures++;
      if (state.failures >= MAX_EMBED_FAILURES) {
        state.vectorNote = `Embeddings unavailable (${err instanceof Error ? err.message : String(err)}); BM25 keyword search only.`;
      }
      return [];
    }
  };

  const ready = (async () => {
    try {
      // Yield one event-loop turn so background indexing never contends with immediate UI startup.
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (state.disposed || ac.signal.aborted) return;

      const files = await walkWorkspaceFiles(opts.workspaceRoot, {
        maxFiles: opts.maxFiles ?? 1500,
        signal: ac.signal,
      });
      if (state.disposed || ac.signal.aborted) return;

      const targets = files.filter((f) => INDEXABLE.test(f));
      state.total = targets.length;
      const concurrency = opts.embed ? 4 : 8;
      for (let i = 0; i < targets.length; i += concurrency) {
        if (state.disposed || ac.signal.aborted) return;
        const batch = targets.slice(i, i + concurrency);
        await Promise.all(
          batch.map(async (rel) => {
            if (state.disposed || ac.signal.aborted) return;
            try {
              const content = await fs.readFile(path.join(opts.workspaceRoot, rel), {
                encoding: "utf8",
                signal: ac.signal,
              });
              if (state.disposed || ac.signal.aborted) return;
              await index.indexFile(rel, content, embedForIndex);
            } catch {
              // Unreadable file or cancelled: skip it.
            } finally {
              if (!state.disposed) state.indexed++;
            }
          }),
        );
        // Yield briefly between batches so foreground streaming and key input stay responsive.
        if (i + concurrency < targets.length && !state.disposed) {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
    } catch (err) {
      if (!state.disposed) {
        state.vectorNote ??= `Index build failed (${err instanceof Error ? err.message : String(err)}); results may be incomplete.`;
      }
    } finally {
      state.building = false;
    }
  })();

  opts.registry.register({
    contract: semanticSearchContract,
    execute: async (input, ctx) => {
      const vectors = !state.building && !state.vectorNote && opts.embed !== undefined;
      let queryNote: string | undefined;
      // The query embedding is one network call: Ctrl+C must not wait for it.
      const embedQuery = opts.embed
        ? (q: string) =>
            new Promise<number[]>((resolve, reject) => {
              const sig = ctx.signal;
              if (sig?.aborted) return reject(new Error("cancelled"));
              const onAbort = () => reject(new Error("cancelled"));
              sig?.addEventListener("abort", onAbort, { once: true });
              (opts.embed as (t: string) => Promise<number[]>)(q).then(
                (v) => {
                  sig?.removeEventListener("abort", onAbort);
                  resolve(v);
                },
                (e) => {
                  sig?.removeEventListener("abort", onAbort);
                  reject(e);
                },
              );
            })
        : undefined;
      let res = await executeSemanticSearch(input, ctx.projectRoot, {
        index,
        enabled: vectors,
        embedQueryFn: embedQuery,
      }).catch(async (err: unknown) => {
        // A query-time embeddings failure degrades this call to BM25; the next call tries again.
        if (ctx.signal?.aborted) throw err;
        queryNote = `Embeddings unavailable (${err instanceof Error ? err.message : String(err)}); BM25 keyword search only.`;
        return executeSemanticSearch(input, ctx.projectRoot, { index, enabled: false });
      });
      if (res.ok && res.data) {
        const data: SemanticSearchOutput = { ...res.data };
        if (state.building) {
          data.note = `Index is still building (${state.indexed}/${state.total} files); showing BM25 keyword results from what is indexed so far.`;
        } else if (state.vectorNote ?? queryNote) {
          data.note = state.vectorNote ?? queryNote;
        }
        res = { ...res, data };
      }
      return res;
    },
  });

  return {
    ready,
    dispose: async () => {
      state.disposed = true;
      ac.abort();
      await ready.catch(() => {});
      index.close();
    },
  };
}
