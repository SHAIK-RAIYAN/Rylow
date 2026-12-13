import type { ModelInfo as CatalogModelInfo } from "@rylow/protocol";
import type { ModelCatalog } from "./catalog/catalog.js";
import { defaultRegistry, type ProviderRegistry } from "./registry.js";
import type { ModelCaps, ModelInfo } from "./types.js";

/** Context window assumed for models the catalog does not know. */
export const UNKNOWN_CONTEXT_WINDOW = 32768;
/** Max output tokens assumed for models the catalog does not know. */
export const UNKNOWN_MAX_OUTPUT = 8192;

/**
 * Returns the provider id of a "provider/model-id" ref, or undefined when the ref
 * has no registered provider prefix.
 */
export function providerOfRef(
  ref: string,
  registry: ProviderRegistry = defaultRegistry,
): string | undefined {
  const slash = ref.indexOf("/");
  if (slash <= 0) return undefined;
  const prefix = ref.slice(0, slash).toLowerCase();
  return registry.has(prefix) ? prefix : undefined;
}

/**
 * Builds conservative request-level ModelInfo for a model the catalog does not know.
 * The protocol family comes from the provider definition; reasoning is off and the
 * window/output limits are small, safe defaults. Returns undefined when the ref has
 * no registered provider prefix.
 */
export function synthesizeModelInfo(
  ref: string,
  registry: ProviderRegistry = defaultRegistry,
): ModelInfo | undefined {
  const provider = providerOfRef(ref, registry);
  if (!provider) return undefined;
  const def = registry.get(provider);
  if (!def) return undefined;
  return {
    id: ref,
    ref,
    name: ref,
    provider,
    family: def.family,
    contextWindow: UNKNOWN_CONTEXT_WINDOW,
    maxOutput: UNKNOWN_MAX_OUTPUT,
    caps: { tools: true, parallelTools: true, reasoning: false },
  };
}

/**
 * Converts a catalog entry into the request-level ModelInfo the agent loop sends.
 * `id` is the full "provider/model-id" ref: the model client strips the provider
 * prefix when it builds the wire request.
 */
export function catalogEntryToModelInfo(
  ref: string,
  entry: CatalogModelInfo,
  registry: ProviderRegistry = defaultRegistry,
): ModelInfo {
  const provider = entry.provider || providerOfRef(ref, registry) || "";
  const family = entry.family ?? registry.get(provider)?.family ?? "openai-chat";
  const caps: ModelCaps = {
    tools: entry.caps.tools,
    parallelTools: entry.caps.parallelTools,
    reasoning: entry.caps.reasoning ?? false,
    samplingParams: entry.caps.samplingParams,
    prefill: entry.caps.prefill,
    forcedToolChoice: entry.caps.forcedToolChoice,
    vision: entry.caps.vision,
    jsonSchema: entry.caps.jsonSchema,
    promptCache: entry.caps.promptCache,
  };
  return {
    id: ref,
    ref,
    name: entry.displayName ?? entry.name ?? ref,
    displayName: entry.displayName,
    provider,
    family,
    contextWindow: entry.contextWindow ?? UNKNOWN_CONTEXT_WINDOW,
    maxOutput: entry.maxOutput ?? UNKNOWN_MAX_OUTPUT,
    caps,
    pricing: entry.pricing,
    freeTier: entry.freeTier,
  };
}

/**
 * Resolves request-level ModelInfo for a model ref: the catalog entry when known,
 * otherwise a synthesized conservative fallback. Undefined when the ref names no
 * registered provider.
 */
export function resolveModelInfo(
  ref: string,
  catalog: ModelCatalog,
  registry: ProviderRegistry = defaultRegistry,
): ModelInfo | undefined {
  const entry = catalog.getModel(ref);
  if (entry) return catalogEntryToModelInfo(ref, entry, registry);
  return synthesizeModelInfo(ref, registry);
}
