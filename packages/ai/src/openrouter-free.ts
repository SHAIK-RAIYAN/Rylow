import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { rylowUserAgent } from "@rylow/protocol";

/**
 * The free path through OpenRouter: the live model list filtered to ":free" models that can
 * call tools, cached on disk, and the key endpoint that reports usage. No limits are
 * invented here; only fields the API returns are exposed.
 */

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export interface OpenRouterFreeModel {
  /** Id as OpenRouter names it ("qwen/qwen3-coder:free"). */
  id: string;
  /** "openrouter/qwen/qwen3-coder:free". */
  ref: string;
  name?: string | undefined;
  contextWindow?: number | undefined;
  maxOutput?: number | undefined;
}

interface FreeCacheFile {
  fetchedAt: number;
  models: OpenRouterFreeModel[];
}

/** ~/.rylow/cache/openrouter-free.json (RYLOW_HOME aware). */
export function openRouterFreeCachePath(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.RYLOW_HOME ? path.resolve(env.RYLOW_HOME) : path.join(os.homedir(), ".rylow");
  return path.join(home, "cache", "openrouter-free.json");
}

const SIX_HOURS_MS = 6 * 3600 * 1000;

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;

/**
 * Free, tool-capable models from an OpenRouter /models body. "Free" means the id ends in
 * ":free" or both token prices are exactly zero; "tool-capable" means the model lists
 * "tools" in supported_parameters. Largest context first, ties by id.
 */
export function filterFreeToolModels(body: unknown): OpenRouterFreeModel[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  const out: OpenRouterFreeModel[] = [];
  for (const raw of data as Array<Record<string, unknown>>) {
    const id = raw.id;
    if (typeof id !== "string" || !id) continue;
    const pricing = raw.pricing as Record<string, unknown> | undefined;
    const zero = (v: unknown) =>
      (typeof v === "string" || typeof v === "number") && Number(v) === 0;
    const free = id.endsWith(":free") || (zero(pricing?.prompt) && zero(pricing?.completion));
    if (!free) continue;
    const params = raw.supported_parameters;
    if (!Array.isArray(params) || !params.includes("tools")) continue;
    const top = raw.top_provider as Record<string, unknown> | undefined;
    out.push({
      id,
      ref: `openrouter/${id}`,
      ...(typeof raw.name === "string" ? { name: raw.name } : {}),
      contextWindow: num(raw.context_length) ?? num(top?.context_length),
      maxOutput: num(top?.max_completion_tokens),
    });
  }
  return out.sort(
    (a, b) => (b.contextWindow ?? 0) - (a.contextWindow ?? 0) || a.id.localeCompare(b.id),
  );
}

function readCache(cachePath: string): FreeCacheFile | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8")) as FreeCacheFile;
    if (typeof parsed.fetchedAt === "number" && Array.isArray(parsed.models)) return parsed;
  } catch {
    // No cache yet, or unreadable: treat as empty.
  }
  return undefined;
}

function writeCache(cachePath: string, data: FreeCacheFile): void {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const tmp = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, cachePath);
  } catch {
    // A cache write failure is not worth a message: the list is simply fetched again.
  }
}

/** Models from the cache only (no network); empty when nothing was fetched yet. */
export function cachedOpenRouterFreeModels(
  cachePath: string = openRouterFreeCachePath(),
): OpenRouterFreeModel[] {
  return readCache(cachePath)?.models ?? [];
}

/** The cached free model for a ref ("openrouter/x:free"), if the list has it. */
export function findOpenRouterFree(
  ref: string,
  cachePath: string = openRouterFreeCachePath(),
): OpenRouterFreeModel | undefined {
  if (!ref.startsWith("openrouter/")) return undefined;
  return cachedOpenRouterFreeModels(cachePath).find((m) => m.ref === ref);
}

export interface ListFreeOptions {
  fetchFn?: typeof fetch | undefined;
  apiKey?: string | undefined;
  /** Ignore a fresh cache. */
  force?: boolean | undefined;
  ttlMs?: number | undefined;
  timeoutMs?: number | undefined;
  cachePath?: string | undefined;
  now?: (() => number) | undefined;
}

export interface ListFreeResult {
  models: OpenRouterFreeModel[];
  fromCache: boolean;
  /** Set when the live list could not be fetched; `models` then holds the stale cache (maybe empty). */
  error?: string | undefined;
}

/** Free tool-capable OpenRouter models: fresh cache, else the live list (3 s), else the stale cache. */
export async function listOpenRouterFreeModels(
  options: ListFreeOptions = {},
): Promise<ListFreeResult> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const cachePath = options.cachePath ?? openRouterFreeCachePath();
  const now = options.now ?? Date.now;
  const cached = readCache(cachePath);
  if (cached && !options.force && now() - cached.fetchedAt < (options.ttlMs ?? SIX_HOURS_MS)) {
    return { models: cached.models, fromCache: true };
  }
  try {
    const headers: Record<string, string> = { "User-Agent": rylowUserAgent() };
    if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;
    const res = await fetchFn(`${OPENROUTER_BASE_URL}/models`, {
      headers,
      signal: AbortSignal.timeout(options.timeoutMs ?? 3000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const models = filterFreeToolModels(await res.json());
    writeCache(cachePath, { fetchedAt: now(), models });
    return { models, fromCache: false };
  } catch (err) {
    return {
      models: cached?.models ?? [],
      fromCache: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** What OpenRouter's key endpoint says about a key. Only returned fields are set. */
export interface OpenRouterKeyInfo {
  label?: string | undefined;
  isFreeTier?: boolean | undefined;
  /** Credits spent, USD. */
  usage?: number | undefined;
  /** Spending cap, USD; null/absent means no cap. */
  limit?: number | undefined;
  /** Credits left under the cap, USD. */
  limitRemaining?: number | undefined;
  /** Requests allowed per interval, when the API says so ("10s"). */
  rateLimit?: { requests: number; interval: string } | undefined;
}

/** GET /api/v1/key. Undefined when the call fails (the caller shows nothing rather than guess). */
export async function fetchOpenRouterKeyInfo(options: {
  apiKey: string;
  fetchFn?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
}): Promise<OpenRouterKeyInfo | undefined> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  try {
    const res = await fetchFn(`${OPENROUTER_BASE_URL}/key`, {
      headers: { Authorization: `Bearer ${options.apiKey}`, "User-Agent": rylowUserAgent() },
      signal: AbortSignal.timeout(options.timeoutMs ?? 3000),
    });
    if (!res.ok) return undefined;
    const data = ((await res.json()) as { data?: Record<string, unknown> }).data;
    if (!data || typeof data !== "object") return undefined;
    const rate = data.rate_limit as Record<string, unknown> | undefined;
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    return {
      ...(typeof data.label === "string" ? { label: data.label } : {}),
      ...(typeof data.is_free_tier === "boolean" ? { isFreeTier: data.is_free_tier } : {}),
      usage: n(data.usage),
      limit: n(data.limit),
      limitRemaining: n(data.limit_remaining),
      ...(rate && typeof rate.requests === "number" && typeof rate.interval === "string"
        ? { rateLimit: { requests: rate.requests, interval: rate.interval } }
        : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * Short status-line text for the key info: "$4.20 left" when the key has a cap, otherwise
 * nothing (a free key without a cap has no number the API gave us).
 */
export function formatKeyQuota(info: OpenRouterKeyInfo | undefined): string | undefined {
  if (!info) return undefined;
  if (info.limitRemaining !== undefined && info.limit !== undefined) {
    return `$${info.limitRemaining.toFixed(2)} left`;
  }
  return undefined;
}
