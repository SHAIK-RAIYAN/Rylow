import type { ModelInfo } from "@rylow/protocol";
import { normalizeModelInfo } from "@rylow/protocol";
import type { ProviderDef } from "./providers/ollama.js";

/**
 * Live model discovery: asks a provider's models endpoint which models it
 * serves. Results are marked evidence "discovered" / source "live" and merged
 * into the catalog (and its cache) by ModelCatalog.refresh.
 *
 * - openai-chat / openai-responses: GET {baseUrl}/models -> data[].id
 *   (OpenRouter also returns context_length and per-token pricing)
 * - anthropic-messages: GET {baseUrl}/models (x-api-key, anthropic-version)
 *   -> data[].id, max_input_tokens, max_tokens
 * - google-genai: GET {baseUrl}/models -> models[] with inputTokenLimit,
 *   outputTokenLimit; only models supporting generateContent
 * - ollama: GET /api/tags, then POST /api/show per model for
 *   model_info["<arch>.context_length"]
 */

export type ListModelsFn = (
  fetchFn: typeof fetch,
  baseUrl: string,
  headers: Record<string, string>,
) => Promise<ModelInfo[]>;

const today = () => new Date().toISOString().slice(0, 10);

function discovered(
  providerId: string,
  id: string,
  extra: { contextWindow?: number | null; maxOutput?: number | null; displayName?: string } = {},
): ModelInfo {
  return {
    ...normalizeModelInfo({
      ref: `${providerId}/${id}`,
      provider: providerId,
      id,
      ...(extra.displayName ? { displayName: extra.displayName } : {}),
      contextWindow: extra.contextWindow ?? null,
      maxOutput: extra.maxOutput ?? null,
      availability: "listed",
      evidence: "discovered",
      source: "live",
      verifiedAt: today(),
    }),
  };
}

const trim = (url: string) => url.replace(/\/+$/, "");

/** Longest a discovery request may take: a host that never answers must not hang the CLI. */
export const DISCOVERY_TIMEOUT_MS = 15_000;

const discoverySignal = (): AbortSignal => AbortSignal.timeout(DISCOVERY_TIMEOUT_MS);

async function getJson(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<Record<string, unknown>> {
  const res = await fetchFn(url, { signal: discoverySignal(), ...init });
  if (!res.ok) {
    throw new Error(`GET ${url} failed: HTTP ${res.status}`);
  }
  return (await res.json()) as Record<string, unknown>;
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

/** OpenAI-compatible GET /models (data[].id). OpenRouter extras are mapped when present. */
export function openAICompatibleLister(providerId: string): ListModelsFn {
  return async (fetchFn, baseUrl, headers) => {
    const body = await getJson(fetchFn, `${trim(baseUrl)}/models`, { headers });
    const data = Array.isArray(body.data) ? body.data : [];
    const out: ModelInfo[] = [];
    for (const raw of data as Record<string, unknown>[]) {
      if (typeof raw.id !== "string" || raw.id.length === 0) continue;
      const info = discovered(providerId, raw.id, {
        contextWindow: num(raw.context_length) ?? num(raw.context_window),
        ...(typeof raw.name === "string" ? { displayName: raw.name } : {}),
      });
      // OpenRouter: pricing.prompt / pricing.completion are USD per token (strings).
      const pricing = raw.pricing as Record<string, unknown> | undefined;
      const perToken = (v: unknown) =>
        typeof v === "string" || typeof v === "number" ? Number(v) : Number.NaN;
      const inP = perToken(pricing?.prompt);
      const outP = perToken(pricing?.completion);
      if (Number.isFinite(inP) && Number.isFinite(outP) && inP >= 0 && outP >= 0) {
        info.pricing = {
          currency: "USD",
          inputPerM: Math.round(inP * 1_000_000 * 1e6) / 1e6,
          outputPerM: Math.round(outP * 1_000_000 * 1e6) / 1e6,
          asOf: today(),
          source: `${trim(baseUrl)}/models`,
        };
      }
      out.push(info);
    }
    return out;
  };
}

/** Anthropic GET /v1/models (needs x-api-key and anthropic-version). */
export function anthropicLister(providerId: string): ListModelsFn {
  return async (fetchFn, baseUrl, headers) => {
    const out: ModelInfo[] = [];
    let afterId: string | undefined;
    for (let page = 0; page < 10; page++) {
      const url = `${trim(baseUrl)}/models?limit=1000${afterId ? `&after_id=${encodeURIComponent(afterId)}` : ""}`;
      const body = await getJson(fetchFn, url, {
        headers: { "anthropic-version": "2023-06-01", ...headers },
      });
      const data = Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : [];
      for (const raw of data) {
        if (typeof raw.id !== "string") continue;
        out.push(
          discovered(providerId, raw.id, {
            contextWindow: num(raw.max_input_tokens),
            maxOutput: num(raw.max_tokens),
            ...(typeof raw.display_name === "string" ? { displayName: raw.display_name } : {}),
          }),
        );
      }
      if (body.has_more !== true || typeof body.last_id !== "string") break;
      afterId = body.last_id;
    }
    return out;
  };
}

/** Gemini GET /v1beta/models; keeps models that support generateContent. */
export function geminiLister(providerId: string): ListModelsFn {
  return async (fetchFn, baseUrl, headers) => {
    const out: ModelInfo[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 10; page++) {
      const url = `${trim(baseUrl)}/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
      const body = await getJson(fetchFn, url, { headers });
      const models = Array.isArray(body.models) ? (body.models as Record<string, unknown>[]) : [];
      for (const raw of models) {
        const methods = Array.isArray(raw.supportedGenerationMethods)
          ? raw.supportedGenerationMethods
          : [];
        if (!methods.includes("generateContent")) continue;
        if (typeof raw.name !== "string") continue;
        const id = raw.name.replace(/^models\//, "");
        out.push(
          discovered(providerId, id, {
            contextWindow: num(raw.inputTokenLimit),
            maxOutput: num(raw.outputTokenLimit),
            ...(typeof raw.displayName === "string" ? { displayName: raw.displayName } : {}),
          }),
        );
      }
      if (typeof body.nextPageToken !== "string" || body.nextPageToken.length === 0) break;
      pageToken = body.nextPageToken;
    }
    return out;
  };
}

/** Native Ollama host for a provider base URL ("http://host:11434/v1" -> "http://host:11434"). */
export function ollamaHost(baseUrl: string): string {
  return trim(baseUrl)
    .replace(/\/v1$/, "")
    .replace(/\/api$/, "");
}

/**
 * Context length from an Ollama /api/show response: the
 * model_info["<general.architecture>.context_length"] value (or any
 * "*.context_length" key when the architecture is not named).
 */
export function ollamaContextLength(show: unknown): number | null {
  const info = (show as { model_info?: Record<string, unknown> } | null)?.model_info;
  if (!info || typeof info !== "object") return null;
  const arch = info["general.architecture"];
  if (typeof arch === "string") {
    const v = num(info[`${arch}.context_length`]);
    if (v) return v;
  }
  for (const [k, v] of Object.entries(info)) {
    if (k.endsWith(".context_length") && num(v)) return num(v);
  }
  return null;
}

/** Ollama: /api/tags for names, /api/show for each model's real context length. */
export const ollamaLister: ListModelsFn = async (fetchFn, baseUrl, headers) => {
  const host = ollamaHost(baseUrl);
  const tags = await getJson(fetchFn, `${host}/api/tags`, { headers });
  const models = Array.isArray(tags.models) ? (tags.models as Record<string, unknown>[]) : [];
  const out: ModelInfo[] = [];
  for (const raw of models) {
    const name = typeof raw.name === "string" ? raw.name : undefined;
    if (!name) continue;
    let contextWindow: number | null = null;
    try {
      const res = await fetchFn(`${host}/api/show`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ model: name }),
        signal: discoverySignal(),
      });
      if (res.ok) contextWindow = ollamaContextLength(await res.json());
    } catch {
      // /api/show is optional: the model stays listed with an unknown window.
    }
    const info = discovered("ollama", name, { contextWindow });
    info.pricing = {
      currency: "USD",
      inputPerM: 0,
      outputPerM: 0,
      asOf: today(),
      source: "local",
    };
    out.push(info);
  }
  return out;
};

/** The lister for a provider: its own `listModels`, else the family default. */
export function listerFor(def: ProviderDef): ListModelsFn | undefined {
  if (def.listModels) return def.listModels;
  if (def.id === "ollama") return ollamaLister;
  switch (def.family) {
    case "openai-chat":
    case "openai-responses":
      return openAICompatibleLister(def.id);
    case "anthropic-messages":
      return anthropicLister(def.id);
    case "google-genai":
      return geminiLister(def.id);
    default:
      return undefined;
  }
}

/**
 * First model a local server reports (vLLM, LM Studio, llama.cpp: GET
 * {baseUrl}/models; Ollama: /api/tags), used when no model id is given or
 * the id is the placeholder "default". Undefined when nothing is served.
 */
export async function firstServedModel(
  def: ProviderDef,
  fetchFn: typeof fetch,
  headers: Record<string, string> = {},
): Promise<string | undefined> {
  if (def.id === "ollama") {
    // Names only: /api/show for every installed model is not needed to pick the first.
    const tags = await getJson(fetchFn, `${ollamaHost(def.baseUrl)}/api/tags`, { headers });
    const first = Array.isArray(tags.models)
      ? (tags.models as Array<{ name?: unknown }>).find((m) => typeof m.name === "string")
      : undefined;
    return typeof first?.name === "string" ? first.name : undefined;
  }
  const lister = listerFor(def);
  if (!lister) return undefined;
  const models = await lister(fetchFn, def.baseUrl, headers);
  return models[0]?.id;
}
