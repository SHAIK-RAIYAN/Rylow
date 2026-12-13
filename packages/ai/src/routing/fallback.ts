import type { ModelCatalog } from "../catalog/catalog.js";
import { providerOfRef } from "../model-info.js";
import type { FallbackResult } from "./types.js";

export interface FallbackChainConfig {
  [model: string]: string[];
}

/** Providers never offered as a fallback target. */
const NON_FALLBACK_PROVIDERS = new Set(["mock"]);

function parseProvider(modelId: string): string {
  const parts = modelId.split("/");
  return parts.length > 1 ? (parts[0] ?? "unknown") : "unknown";
}

/**
 * Providers present in the catalog, in catalog order (the seed orders them by
 * recommendation), without test-only providers.
 */
export function catalogProviders(catalog: ModelCatalog): string[] {
  const providers: string[] = [];
  for (const m of catalog.listModels()) {
    if (m.provider && !NON_FALLBACK_PROVIDERS.has(m.provider) && !providers.includes(m.provider)) {
      providers.push(m.provider);
    }
  }
  return providers;
}

/**
 * The model to start with when nothing is configured: the default of the first
 * catalog provider that has one. Undefined for an empty catalog.
 */
export function defaultCatalogModel(catalog: ModelCatalog): string | undefined {
  for (const provider of catalogProviders(catalog)) {
    const ref = catalog.defaultFor(provider);
    if (ref) return ref;
  }
  return undefined;
}

/**
 * Fallback candidates when `failedModel` is rate limited or down: the catalog's
 * recommended model of every other provider, in catalog order. Ids come from the
 * catalog, never from a hard-coded list.
 */
export function buildFallbackChain(catalog: ModelCatalog, failedModel: string): string[] {
  const failedProvider = providerOfRef(failedModel) ?? parseProvider(failedModel);
  const chain: string[] = [];
  for (const provider of catalogProviders(catalog)) {
    if (provider === failedProvider) continue;
    const ref = catalog.defaultFor(provider);
    if (ref && ref !== failedModel) chain.push(ref);
  }
  return chain;
}

export class FallbackManager {
  private readonly chains: FallbackChainConfig;
  private readonly catalog: ModelCatalog | undefined;

  /**
   * @param customChains explicit chains per model (user settings)
   * @param catalog source of the default chains; without it only custom chains apply
   */
  constructor(customChains: FallbackChainConfig = {}, catalog?: ModelCatalog | undefined) {
    this.chains = { ...customChains };
    this.catalog = catalog;
  }

  isFallbackTrigger(error: unknown): boolean {
    if (!error) return false;
    const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();

    return (
      msg.includes("429") ||
      msg.includes("rate limit") ||
      msg.includes("rate_limit") ||
      msg.includes("resource_exhausted") ||
      msg.includes("quota") ||
      msg.includes("503") ||
      msg.includes("overloaded") ||
      msg.includes("service unavailable") ||
      msg.includes("fetch failed") ||
      msg.includes("econnrefused") ||
      msg.includes("network")
    );
  }

  resolveFallback(
    failedModel: string,
    error: unknown,
    availableModels?: string[],
  ): FallbackResult | null {
    if (!this.isFallbackTrigger(error)) {
      return null;
    }

    const chain =
      this.chains[failedModel] ??
      (this.catalog ? buildFallbackChain(this.catalog, failedModel) : []);

    const errMessage = error instanceof Error ? error.message : String(error);

    // Pick first candidate in chain that is not the failed model and is available (if list provided)
    for (const candidate of chain) {
      if (candidate === failedModel) continue;
      if (availableModels && availableModels.length > 0 && !availableModels.includes(candidate)) {
        continue;
      }

      return {
        fromModel: failedModel,
        toModel: candidate,
        fromProvider: parseProvider(failedModel),
        toProvider: parseProvider(candidate),
        reason: errMessage,
      };
    }

    return null;
  }

  formatFallbackNotice(result: FallbackResult): string {
    return `[FALLBACK] Switched from ${result.fromModel} to ${result.toModel} (${result.toProvider}): ${result.reason}`;
  }
}
