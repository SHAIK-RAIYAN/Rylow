import type { ListModelsFn } from "../discovery.js";
import type { Quirks } from "../quirks.js";
import type { ModelInfo, ProtocolFamily } from "../types.js";

export interface ProviderDef {
  id: string;
  name: string;
  family: ProtocolFamily;
  fallbackFamily?: ProtocolFamily | undefined;
  baseUrl: string;
  authType: "none" | "bearer" | "header";
  authHeader?: string | undefined;
  apiKeyEnv?: string | undefined;
  quirks?: Quirks | undefined;
  defaultModel?: string | undefined;
  tier?: "free" | "paid" | undefined;
  dataPolicyNote?: string | undefined;
  docUrl?: string | undefined;
  /** Extra request headers (settings providers.<id>.headers). */
  headers?: Record<string, string> | undefined;
  /** Ollama: stream through the native /api/chat endpoint (falls back to /v1). */
  ollamaNative?: boolean | undefined;
  /** Ollama: context length sent as options.num_ctx (default 32768). */
  numCtx?: number | undefined;
  /** Live model listing; defaults to the protocol family's models endpoint (discovery.ts). */
  listModels?: ListModelsFn | undefined;
}

export const OLLAMA_DEFAULT_BASE_URL = "http://localhost:11434/v1";

/**
 * Ollama base URL from OLLAMA_HOST ("host", "host:port", "http(s)://host:port").
 * A bind-all host (0.0.0.0 / ::) is reached through localhost. Falls back to
 * http://localhost:11434/v1 when unset or unparsable.
 */
export function resolveOllamaBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.OLLAMA_HOST?.trim();
  if (!raw) return OLLAMA_DEFAULT_BASE_URL;
  try {
    const hasScheme = /^[a-z]+:\/\//i.test(raw);
    const url = new URL(hasScheme ? raw : `http://${raw}`);
    if (url.hostname === "0.0.0.0" || url.hostname === "[::]") url.hostname = "localhost";
    if (!url.port && !hasScheme) url.port = "11434";
    const base = `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
    return base.endsWith("/v1") ? base : `${base}/v1`;
  } catch {
    return OLLAMA_DEFAULT_BASE_URL;
  }
}

/**
 * Ollama (local, or Ollama Cloud at https://ollama.com with OLLAMA_API_KEY sent
 * as a Bearer token). Streams through native /api/chat so num_ctx can be set.
 * No default model: the first installed model is discovered at startup.
 */
export const ollamaProvider: ProviderDef = {
  id: "ollama",
  name: "Ollama (Local)",
  family: "openai-chat",
  baseUrl: OLLAMA_DEFAULT_BASE_URL,
  authType: "none",
  apiKeyEnv: "OLLAMA_API_KEY",
  ollamaNative: true,
  quirks: {
    streamUsage: false,
    toolCallIdsMissing: true,
    noToolChoice: true,
  },
};

// ============================================================================
// Native Ollama /api/tags Model Discovery
// ============================================================================

export interface OllamaModelTagDetails {
  parent_model?: string | undefined;
  format?: string | undefined;
  family?: string | undefined;
  families?: string[] | undefined;
  parameter_size?: string | undefined;
  quantization_level?: string | undefined;
}

export interface OllamaModelTag {
  name: string;
  model?: string | undefined;
  modified_at?: string | undefined;
  size?: number | undefined;
  digest?: string | undefined;
  details?: OllamaModelTagDetails | undefined;
}

export interface OllamaTagsResponse {
  models: OllamaModelTag[];
}

/**
 * Converts native Ollama model tag record to canonical ModelInfo.
 */
export function convertOllamaTagToModelInfo(tag: OllamaModelTag): ModelInfo {
  const name = tag.name;
  const paramSize = tag.details?.parameter_size;
  const quant = tag.details?.quantization_level;

  let displayName = name;
  const annotations: string[] = [];
  if (paramSize) annotations.push(paramSize);
  if (quant) annotations.push(quant);
  if (annotations.length > 0) {
    displayName = `${name} (${annotations.join(", ")})`;
  }

  const lowerName = name.toLowerCase();
  const isReasoning =
    lowerName.includes("r1") || lowerName.includes("reasoner") || lowerName.includes("thinking");

  // Determine tool support based on common open models
  const supportsTools =
    lowerName.includes("llama3") ||
    lowerName.includes("qwen") ||
    lowerName.includes("mistral") ||
    lowerName.includes("hermes") ||
    lowerName.includes("deepseek") ||
    lowerName.includes("command") ||
    lowerName.includes("gpt-oss") ||
    lowerName.includes("gemma3") ||
    lowerName.includes("phi4") ||
    lowerName.includes("granite");

  return {
    id: name,
    name: displayName,
    provider: "ollama",
    family: "openai-chat",
    // Rylow asks Ollama for this window (num_ctx), whatever the model could do.
    contextWindow: 32768,
    maxOutput: 4096,
    caps: {
      tools: supportsTools,
      parallelTools: false,
      reasoning: isReasoning,
      streaming: true,
    },
    cost: {
      inputPerMillionUsd: 0,
      outputPerMillionUsd: 0,
    },
    tier: "free",
  };
}

/**
 * Fetches models list from native Ollama GET /api/tags endpoint.
 */
export async function fetchOllamaModels(
  baseUrl = "http://localhost:11434",
  fetchFn: typeof fetch = globalThis.fetch,
  headers: Record<string, string> = {},
): Promise<ModelInfo[]> {
  const host = baseUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "");
  const tagsUrl = `${host}/api/tags`;

  // Ollama Cloud needs the Bearer key here too.
  const res = await fetchFn(tagsUrl, { headers, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    throw new Error(`Failed to fetch Ollama models from ${tagsUrl}: HTTP ${res.status}`);
  }

  const data = (await res.json()) as OllamaTagsResponse;
  if (!data?.models || !Array.isArray(data.models)) {
    return [];
  }

  return data.models.map(convertOllamaTagToModelInfo);
}
