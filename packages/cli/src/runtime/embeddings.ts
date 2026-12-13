import { ollamaHost, type ProviderRegistry } from "@rylow/ai";

export type EmbedFn = (text: string) => Promise<number[]>;

export interface EmbedOptions {
  registry: ProviderRegistry;
  /** Provider id from settings.context.semanticIndex.provider. */
  provider: string;
  /** Embedding model id from settings.context.semanticIndex.model. */
  model: string;
  fetchFn?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
}

function toVector(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.some((n) => typeof n !== "number")) {
    throw new Error("embeddings response did not contain a numeric vector");
  }
  return raw as number[];
}

/**
 * Builds an embedding function for the configured provider: Ollama's native
 * /api/embed, or an OpenAI-compatible /embeddings endpoint for other providers.
 * Fails loudly (a clear error per call) if the provider is unknown or has no
 * embeddings endpoint; callers fall back to BM25 and say so.
 */
export function createEmbedFn(opts: EmbedOptions): EmbedFn {
  const doFetch = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 30_000;

  return async (text) => {
    const resolved = await opts.registry.resolveProviderAsync(opts.provider);
    if (!resolved) throw new Error(`Unknown embeddings provider '${opts.provider}'`);
    const { def, headers } = resolved;

    if (def.id === "ollama") {
      const res = await doFetch(`${ollamaHost(def.baseUrl)}/api/embed`, {
        method: "POST",
        headers,
        body: JSON.stringify({ model: opts.model, input: text }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`Ollama embeddings failed: HTTP ${res.status}`);
      const body = (await res.json()) as { embeddings?: unknown[] };
      return toVector(body.embeddings?.[0]);
    }

    if (def.id === "anthropic") {
      throw new Error("Provider 'anthropic' has no embeddings endpoint");
    }

    const res = await doFetch(`${def.baseUrl.replace(/\/+$/, "")}/embeddings`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: opts.model, input: text }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Embeddings request to '${def.id}' failed: HTTP ${res.status}`);
    }
    const body = (await res.json()) as { data?: Array<{ embedding?: unknown }> };
    return toVector(body.data?.[0]?.embedding);
  };
}
