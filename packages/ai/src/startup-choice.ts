import type { ModelCatalog } from "./catalog/catalog.js";
import { providerOffersFreeTier } from "./free.js";
import { type LocalServer, pickBestLocalModel } from "./local-detect.js";
import { providerOfRef } from "./model-info.js";
import type { ProviderRegistry } from "./registry.js";

/**
 * Which model Rylow starts with when the person did not pass one. The rule is fixed and
 * explainable, and it never moves a person to a paid model while a free or local option
 * they configured is ready:
 *
 *   1. the last model they used, when it can still run (its key or its server is there);
 *   2. a tool-capable local model that is running (private, free);
 *   3. a provider with a key whose free tier covers its default model;
 *   4. a provider with a key, in PAID_ORDER (never the registry order).
 */
export const PAID_ORDER: readonly string[] = [
  "anthropic",
  "openai",
  "google",
  "xai",
  "deepseek",
  "mistral",
  "qwen",
  "moonshot",
  "zai",
  "groq",
  "cerebras",
  "together",
  "fireworks",
  "openrouter",
];

export type StartupReason = "last-used" | "local" | "free-key" | "key";

export interface StartupChoice {
  ref: string;
  reason: StartupReason;
  /** Other ready providers that were not chosen (for a one-line "also available" note). */
  alsoReady: string[];
}

export interface StartupChoiceInput {
  /** Saved default model ("provider/id"), if any. */
  lastUsed?: string | undefined;
  /** Provider ids whose key resolves (env, keychain or file). */
  readyProviders: readonly string[];
  /** Local servers found by the detector (empty when detection has not finished). */
  localServers: readonly LocalServer[];
  registry: ProviderRegistry;
  catalog: Pick<ModelCatalog, "getModel" | "defaultFor">;
}

/** Position of a provider in the paid order; unknown providers sort last, then by id. */
function paidRank(id: string): number {
  const i = PAID_ORDER.indexOf(id);
  return i === -1 ? PAID_ORDER.length : i;
}

export function chooseStartupModel(input: StartupChoiceInput): StartupChoice | undefined {
  const { registry, catalog } = input;
  const ready = new Set(input.readyProviders.map((id) => (id === "gemini" ? "google" : id)));
  const cloudReady = [...ready].filter((id) => registry.get(id)?.authType !== "none");

  const result = (ref: string, reason: StartupReason, chosenProvider: string): StartupChoice => ({
    ref,
    reason,
    alsoReady: cloudReady
      .filter((id) => id !== chosenProvider)
      .sort((a, b) => paidRank(a) - paidRank(b)),
  });

  if (input.lastUsed) {
    const provider = providerOfRef(input.lastUsed, registry);
    const def = provider ? registry.get(provider) : undefined;
    // A local model is trusted: the server may simply not be started yet, and the error
    // says how to start it. A cloud model needs its key.
    if (provider && def && (def.authType === "none" || ready.has(provider))) {
      return result(input.lastUsed, "last-used", provider);
    }
  }

  const localModels = input.localServers.flatMap((s) => s.models).filter((m) => m.tools !== false);
  const local = pickBestLocalModel(localModels);
  if (local) return result(local.ref, "local", local.ref.split("/")[0] ?? "");

  const candidates = cloudReady
    .map((id) => ({ id, ref: catalog.defaultFor(id), def: registry.get(id) }))
    .filter((c): c is { id: string; ref: string; def: NonNullable<typeof c.def> } =>
      Boolean(c.ref && c.def),
    );
  // Nothing else is ready: keep the saved model; its first request says how to connect.
  const keepSaved = (): StartupChoice | undefined =>
    input.lastUsed
      ? result(input.lastUsed, "last-used", providerOfRef(input.lastUsed, registry) ?? "")
      : undefined;
  if (candidates.length === 0) return keepSaved();
  const rank = (c: (typeof candidates)[number]) => (providerOffersFreeTier(c.def, catalog) ? 0 : 1);
  candidates.sort(
    (a, b) => rank(a) - rank(b) || paidRank(a.id) - paidRank(b.id) || a.id.localeCompare(b.id),
  );
  const best = candidates[0];
  if (!best) return keepSaved();
  return result(best.ref, rank(best) === 0 ? "free-key" : "key", best.id);
}
