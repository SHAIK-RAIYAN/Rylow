import { ollamaContextLength } from "./discovery.js";
import { resolveOllamaBaseUrl } from "./providers/ollama.js";

/**
 * Background detection of local model servers: Ollama, LM Studio, llama.cpp, vLLM and Jan.
 * Every probe is a short GET/POST to a local port with a hard timeout, so a missing server
 * costs nothing and detection never blocks the first paint. Nothing leaves the machine
 * (the hosts are fixed to localhost, except the one the person set in OLLAMA_HOST).
 */

export interface LocalModel {
  /** Model id as the server names it ("qwen3-coder:30b"). */
  id: string;
  /** Full ref, "ollama/qwen3-coder:30b". */
  ref: string;
  /** Context window the server reports, when it does. */
  contextWindow?: number | undefined;
  /** True / false when the server says; undefined when it does not report capabilities. */
  tools?: boolean | undefined;
  /** Embedding-only model: never chosen for chat. */
  embedding: boolean;
  /** Loaded into memory right now (Ollama /api/ps, LM Studio state). */
  loaded?: boolean | undefined;
}

export interface LocalServer {
  providerId: string;
  name: string;
  /** Provider base URL ending in /v1. */
  baseUrl: string;
  models: LocalModel[];
}

interface LocalTarget {
  providerId: string;
  name: string;
  port: number;
  baseUrl: (env: NodeJS.ProcessEnv) => string;
}

export const LOCAL_TARGETS: readonly LocalTarget[] = [
  {
    providerId: "ollama",
    name: "Ollama",
    port: 11434,
    baseUrl: (env) => resolveOllamaBaseUrl(env),
  },
  {
    providerId: "lmstudio",
    name: "LM Studio",
    port: 1234,
    baseUrl: () => "http://localhost:1234/v1",
  },
  {
    providerId: "llamacpp",
    name: "llama.cpp",
    port: 8080,
    baseUrl: () => "http://localhost:8080/v1",
  },
  { providerId: "vllm", name: "vLLM", port: 8000, baseUrl: () => "http://localhost:8000/v1" },
  { providerId: "jan", name: "Jan", port: 1337, baseUrl: () => "http://localhost:1337/v1" },
];

/** Default probe timeout: a local server answers in a few ms or is not there. */
export const LOCAL_PROBE_TIMEOUT_MS = 300;

const EMBEDDING_ID =
  /(^|[-_/:.])(embed|embedding|embeddings|bge|e5|minilm|gte|nomic-embed)([-_/:.]|$)/i;

/** True for ids that name an embedding model (a fallback when the server does not say). */
export function looksLikeEmbeddingModel(id: string): boolean {
  return EMBEDDING_ID.test(id);
}

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;

type Json = Record<string, unknown>;

async function getJson(
  fetchFn: typeof fetch,
  url: string,
  timeoutMs: number,
  init: RequestInit = {},
): Promise<Json | undefined> {
  try {
    const res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return undefined;
    const body = (await res.json()) as unknown;
    return body && typeof body === "object" ? (body as Json) : undefined;
  } catch {
    return undefined;
  }
}

function host(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "");
}

async function probeOllama(
  target: LocalTarget,
  baseUrl: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<LocalServer | undefined> {
  const root = host(baseUrl);
  const tags = await getJson(fetchFn, `${root}/api/tags`, timeoutMs);
  if (!tags) return undefined;
  const names = (Array.isArray(tags.models) ? (tags.models as Json[]) : [])
    .map((m) => ({
      name: typeof m.name === "string" ? m.name : undefined,
      families: [
        (m.details as Json | undefined)?.family,
        ...(((m.details as Json | undefined)?.families as unknown[] | undefined) ?? []),
      ].filter((f): f is string => typeof f === "string"),
    }))
    .filter((m): m is { name: string; families: string[] } => Boolean(m.name))
    .slice(0, 40);
  const ps = await getJson(fetchFn, `${root}/api/ps`, timeoutMs);
  const loaded = new Set(
    (Array.isArray(ps?.models) ? (ps.models as Json[]) : []).flatMap((m) =>
      typeof m.name === "string" ? [m.name] : [],
    ),
  );
  const models = await Promise.all(
    names.map(async ({ name, families }): Promise<LocalModel> => {
      const show = await getJson(fetchFn, `${root}/api/show`, timeoutMs, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: name }),
      });
      const caps = Array.isArray(show?.capabilities)
        ? (show.capabilities as unknown[]).filter((c): c is string => typeof c === "string")
        : undefined;
      const embedding =
        caps !== undefined
          ? caps.includes("embedding") && !caps.includes("completion")
          : looksLikeEmbeddingModel(name) || families.some((f) => /bert/i.test(f));
      return {
        id: name,
        ref: `${target.providerId}/${name}`,
        contextWindow: show ? (ollamaContextLength(show) ?? undefined) : undefined,
        tools: caps ? caps.includes("tools") : undefined,
        embedding,
        loaded: loaded.has(name),
      };
    }),
  );
  return { providerId: target.providerId, name: target.name, baseUrl, models };
}

async function probeLmStudio(
  target: LocalTarget,
  baseUrl: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<LocalServer | undefined> {
  const v0 = await getJson(fetchFn, `${host(baseUrl)}/api/v0/models`, timeoutMs);
  if (!v0 || !Array.isArray(v0.data)) return probeOpenAiList(target, baseUrl, fetchFn, timeoutMs);
  const models = (v0.data as Json[]).flatMap((m): LocalModel[] => {
    if (typeof m.id !== "string") return [];
    const caps = Array.isArray(m.capabilities)
      ? (m.capabilities as unknown[]).filter((c): c is string => typeof c === "string")
      : undefined;
    const type = typeof m.type === "string" ? m.type : undefined;
    return [
      {
        id: m.id,
        ref: `${target.providerId}/${m.id}`,
        contextWindow: num(m.loaded_context_length) ?? num(m.max_context_length),
        tools: caps ? caps.includes("tool_use") : undefined,
        embedding: type ? type === "embeddings" : looksLikeEmbeddingModel(m.id),
        loaded: m.state === "loaded",
      },
    ];
  });
  return { providerId: target.providerId, name: target.name, baseUrl, models };
}

/** OpenAI-style GET /v1/models: llama.cpp, vLLM, Jan (and LM Studio without /api/v0). */
async function probeOpenAiList(
  target: LocalTarget,
  baseUrl: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<LocalServer | undefined> {
  const body = await getJson(fetchFn, `${baseUrl.replace(/\/+$/, "")}/models`, timeoutMs);
  if (!body || !Array.isArray(body.data)) return undefined;
  const models = (body.data as Json[]).flatMap((m): LocalModel[] => {
    if (typeof m.id !== "string") return [];
    const meta = (m.meta ?? undefined) as Json | undefined;
    return [
      {
        id: m.id,
        ref: `${target.providerId}/${m.id}`,
        contextWindow: num(m.max_model_len) ?? num(meta?.n_ctx_train),
        tools: undefined,
        embedding: looksLikeEmbeddingModel(m.id),
      },
    ];
  });
  return { providerId: target.providerId, name: target.name, baseUrl, models };
}

export interface ProbeLocalOptions {
  fetchFn?: typeof fetch | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  timeoutMs?: number | undefined;
}

/** Probes every known local server in parallel; returns the ones that answered. */
export async function probeLocalServers(options: ProbeLocalOptions = {}): Promise<LocalServer[]> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const env = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? LOCAL_PROBE_TIMEOUT_MS;
  const results = await Promise.all(
    LOCAL_TARGETS.map(async (target) => {
      const baseUrl = target.baseUrl(env);
      try {
        if (target.providerId === "ollama")
          return await probeOllama(target, baseUrl, fetchFn, timeoutMs);
        if (target.providerId === "lmstudio")
          return await probeLmStudio(target, baseUrl, fetchFn, timeoutMs);
        return await probeOpenAiList(target, baseUrl, fetchFn, timeoutMs);
      } catch {
        return undefined;
      }
    }),
  );
  return results.filter((s): s is LocalServer => s !== undefined);
}

/**
 * Session cache of the local servers. `start()` probes in the background and returns at
 * once; `refresh()` probes again (used when /model opens or a local connection is refused).
 * Concurrent refreshes share one probe.
 */
export class LocalDetector {
  private current: LocalServer[] = [];
  private inflight: Promise<LocalServer[]> | undefined;
  private probedOnce = false;
  private readonly listeners = new Set<(servers: readonly LocalServer[]) => void>();

  constructor(private readonly options: ProbeLocalOptions = {}) {}

  /** Starts the first probe without waiting for it. Safe to call more than once. */
  start(): void {
    if (!this.probedOnce && !this.inflight) void this.refresh();
  }

  /** True once at least one probe has finished. */
  get probed(): boolean {
    return this.probedOnce;
  }

  /** The servers found by the latest finished probe. */
  servers(): readonly LocalServer[] {
    return this.current;
  }

  /** Probes now (joins a probe already running) and resolves with the servers found. */
  refresh(): Promise<LocalServer[]> {
    if (this.inflight) return this.inflight;
    const run = probeLocalServers(this.options)
      .catch(() => [] as LocalServer[])
      .then((servers) => {
        this.current = servers;
        this.probedOnce = true;
        for (const l of this.listeners) {
          try {
            l(servers);
          } catch {
            // A broken listener must not reject the probe (start() does not await it).
          }
        }
        return servers;
      })
      .finally(() => {
        this.inflight = undefined;
      });
    this.inflight = run;
    return run;
  }

  /** Call when a request to a local server was refused: the cache may be stale. */
  noteRefused(): Promise<LocalServer[]> {
    return this.refresh();
  }

  onChange(listener: (servers: readonly LocalServer[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Chat-capable models of all running servers (embedding models left out). */
  chatModels(): LocalModel[] {
    return this.current.flatMap((s) => s.models.filter((m) => !m.embedding));
  }

  /** The detected model for a ref, if any. */
  find(ref: string): LocalModel | undefined {
    for (const s of this.current) {
      const m = s.models.find((x) => x.ref === ref);
      if (m) return m;
    }
    return undefined;
  }
}

/** The detector the interactive app and the startup choice share. */
export const defaultLocalDetector = new LocalDetector();

/**
 * Best local chat model: tool-capable first (reported true, then unknown), never an
 * embedding model, bigger context first, loaded before not loaded; ties by id so the
 * choice is deterministic. A model reported without tools is picked only if nothing else exists.
 */
export function pickBestLocalModel(models: readonly LocalModel[]): LocalModel | undefined {
  const rank = (m: LocalModel): number => (m.tools === true ? 0 : m.tools === undefined ? 1 : 2);
  return models
    .filter((m) => !m.embedding)
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        Number(b.loaded ?? false) - Number(a.loaded ?? false) ||
        (b.contextWindow ?? 0) - (a.contextWindow ?? 0) ||
        a.ref.localeCompare(b.ref),
    )[0];
}
