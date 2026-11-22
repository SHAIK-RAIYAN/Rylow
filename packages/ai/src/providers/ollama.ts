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
}

export const ollamaProvider: ProviderDef = {
  id: "ollama",
  name: "Ollama (Local)",
  family: "openai-chat",
  baseUrl: "http://localhost:11434/v1",
  authType: "none",
  quirks: {
    streamUsage: false,
    toolCallIdsMissing: true,
  },
  defaultModel: "llama3.2",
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
    lowerName.includes("command");

  return {
    id: name,
    name: displayName,
    provider: "ollama",
    family: "openai-chat",
    contextWindow: 128000,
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
): Promise<ModelInfo[]> {
  const host = baseUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "");
  const tagsUrl = `${host}/api/tags`;

  const res = await fetchFn(tagsUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch Ollama models from ${tagsUrl}: HTTP ${res.status}`);
  }

  const data = (await res.json()) as OllamaTagsResponse;
  if (!data?.models || !Array.isArray(data.models)) {
    return [];
  }

  return data.models.map(convertOllamaTagToModelInfo);
}
