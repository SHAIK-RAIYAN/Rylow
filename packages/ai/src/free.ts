import type { ModelCatalog } from "./catalog/catalog.js";
import { providerOfRef } from "./model-info.js";
import type { ProviderDef } from "./providers/ollama.js";
import { defaultRegistry, type ProviderRegistry } from "./registry.js";

/**
 * Which models cost nothing, decided from data and never from the spelling of an id:
 * - "local": a keyless server on this machine.
 * - "free": the model itself is free (OpenRouter ":free" ids, or a catalog price of 0/0).
 * - "free-tier": the provider has a free tier that covers this model (Gemini, Groq). The
 *   tier has limits and may log prompts; no numbers are claimed here.
 */
export type FreeKind = "local" | "free" | "free-tier";

export interface FreeLookup {
  registry?: ProviderRegistry | undefined;
  catalog?: Pick<ModelCatalog, "getModel" | "defaultFor"> | undefined;
}

/** True when the provider runs on this machine and needs no key. */
export function isLocalProvider(def: ProviderDef | undefined): boolean {
  return def?.authType === "none";
}

/** True when keys from this provider normally get a free tier (provider flag or catalog entry). */
export function providerOffersFreeTier(
  def: ProviderDef | undefined,
  catalog?: FreeLookup["catalog"],
): boolean {
  if (!def || isLocalProvider(def)) return false;
  if (def.tier === "free") return true;
  const ref = catalog?.defaultFor(def.id);
  return Boolean(ref && catalog?.getModel(ref)?.freeTier?.available);
}

/** The free kind of a model ref, or undefined when it is paid or unknown. */
export function freeKindOf(ref: string, lookup: FreeLookup = {}): FreeKind | undefined {
  const registry = lookup.registry ?? defaultRegistry;
  const providerId = providerOfRef(ref, registry);
  if (!providerId) return undefined;
  const def = registry.get(providerId);
  if (isLocalProvider(def)) return "local";
  if (ref.endsWith(":free")) return "free";
  const entry = lookup.catalog?.getModel(ref);
  const price = entry?.pricing;
  if (price && price.inputPerM === 0 && price.outputPerM === 0) return "free";
  if (entry?.freeTier?.available) return "free-tier";
  // A model the catalog does not list (a live id) on a free-tier provider is covered too.
  if (!entry && def?.tier === "free") return "free-tier";
  return undefined;
}

/** True for anything the status line may call "free". */
export function isFreeRef(ref: string, lookup: FreeLookup = {}): boolean {
  return freeKindOf(ref, lookup) !== undefined;
}
