import {
  fetchOllamaModels,
  getModelEffortInfo,
  type ModelCatalog,
  type ProviderDef,
  type ProviderRegistry,
} from "@rylow/ai";
import type { ModelInfo } from "@rylow/protocol";
import type { SelectorItem } from "@rylow/tui";

/**
 * Model and provider pickers. Every model id shown here comes from the model
 * catalog (seed + discovered + user entries); nothing is hard-coded, so the
 * pickers can never drift from the catalog defaults.
 */

/** Hosted providers that need an API key (local servers and the "gemini" alias excluded). */
export function hostedProviders(registry: ProviderRegistry): ProviderDef[] {
  return registry.list().filter((p) => p.authType !== "none" && p.id !== "gemini");
}

function formatContext(m: ModelInfo): string | undefined {
  if (!m.contextWindow) return undefined;
  return m.contextWindow >= 1_000_000
    ? `${Math.round(m.contextWindow / 100_000) / 10}M ctx`
    : `${Math.round(m.contextWindow / 1000)}k ctx`;
}

function formatPrice(m: ModelInfo): string | undefined {
  const p = m.pricing;
  if (p?.inputPerM == null || p.outputPerM == null) return undefined;
  return `$${p.inputPerM}/$${p.outputPerM} per 1M`;
}

/** One-line description: context, price, free tier and effort support. */
export function describeModel(m: ModelInfo): string {
  const parts = [formatContext(m), formatPrice(m)];
  if (m.freeTier?.available) parts.push("free tier");
  if (getModelEffortInfo(m).supported) parts.push("effort");
  return parts.filter((p): p is string => Boolean(p)).join(" · ");
}

/** Short model id without the provider prefix. */
export function bareId(ref: string): string {
  const slash = ref.indexOf("/");
  return slash > 0 ? ref.slice(slash + 1) : ref;
}

/**
 * Selector items for the /model picker: every pickable catalog model, grouped by
 * provider. `hasKey` decides the "ready" badge; the current model is starred.
 */
export function modelPickerItems(
  catalog: ModelCatalog,
  registry: ProviderRegistry,
  options: {
    current?: string | undefined;
    hasKey: (providerId: string) => boolean;
    /** Only list this provider's models. */
    provider?: string | undefined;
  },
): SelectorItem<string>[] {
  const items: SelectorItem<string>[] = [];
  for (const def of registry.list()) {
    if (def.id === "gemini") continue;
    if (options.provider && def.id !== options.provider) continue;
    const recommended = catalog.defaultFor(def.id);
    for (const m of catalog.pickerModels(def.id)) {
      if (!m.ref) continue;
      const ready = def.authType === "none" || options.hasKey(def.id);
      const badges: string[] = [];
      if (m.ref === options.current) badges.push("★ current");
      if (m.ref === recommended) badges.push("recommended");
      if (ready) badges.push(def.authType === "none" ? "local" : "ready");
      items.push({
        id: m.ref,
        label: bareId(m.ref),
        badge: badges.length > 0 ? badges.join(" · ") : undefined,
        description: describeModel(m),
        group: def.name,
      });
    }
  }
  return items;
}

/** Plain-text model list (non-interactive /model). */
export function modelListLines(catalog: ModelCatalog, registry: ProviderRegistry): string[] {
  const lines: string[] = [];
  for (const def of registry.list()) {
    if (def.id === "gemini") continue;
    for (const m of catalog.pickerModels(def.id)) {
      if (!m.ref) continue;
      lines.push(`  • ${m.ref.padEnd(44)} ${describeModel(m)}`);
    }
  }
  return lines;
}

/**
 * Provider choices for /login and onboarding: hosted providers, each described
 * by its recommended catalog model.
 */
export function providerPickerItems(
  catalog: ModelCatalog,
  registry: ProviderRegistry,
  hasKey: (providerId: string) => boolean,
): SelectorItem<string>[] {
  return hostedProviders(registry).map((def) => {
    const ref = catalog.defaultFor(def.id);
    const model = ref ? catalog.getModel(ref) : undefined;
    const freeTier = model?.freeTier?.available ? " · free tier" : "";
    return {
      id: def.id,
      label: def.name,
      badge: hasKey(def.id) ? `ready${freeTier}` : freeTier.slice(3) || undefined,
      description: ref ? `Default: ${bareId(ref)}` : undefined,
    };
  });
}

/**
 * Models installed on the local Ollama server, as picker items (1 s timeout).
 * Empty when Ollama is not reachable or has no models.
 */
export async function localOllamaItems(
  registry: ProviderRegistry,
  fetchFn: typeof fetch = globalThis.fetch,
): Promise<SelectorItem<string>[]> {
  const def = registry.get("ollama");
  if (!def) return [];
  const timed: typeof fetch = (input, init) =>
    fetchFn(input, { ...init, signal: AbortSignal.timeout(1000) });
  try {
    const models = await fetchOllamaModels(def.baseUrl, timed);
    return models.map((m) => ({
      id: `ollama/${m.id}`,
      label: m.id ?? "",
      badge: "local",
      description: m.name !== m.id ? m.name : "Installed on the local Ollama server",
    }));
  } catch {
    return [];
  }
}

/** What each effort level costs and buys, in plain words (the native parameter stays in debug output). */
const EFFORT_TRADEOFF: Record<string, string> = {
  minimal: "Fastest and cheapest, little deliberate thinking",
  low: "Faster and cheaper, lighter thinking",
  medium: "Balanced speed and thoroughness",
  high: "Slower, more thorough",
  xhigh: "Much slower, very thorough",
  max: "Slowest, most thorough",
};

/**
 * Effort choices for a model: its catalog-mapped levels (default first), or a
 * single "provider default" item when the catalog maps none.
 */
export function effortPickerItems(model: ModelInfo | undefined): SelectorItem<string>[] {
  const info = getModelEffortInfo(model);
  if (!info.supported) {
    return [
      {
        id: "default",
        label: "provider default",
        description: "This model has no documented effort levels; the provider decides.",
      },
    ];
  }
  const levels = [...info.supportedLevels];
  const def = info.defaultLevel && levels.includes(info.defaultLevel) ? info.defaultLevel : null;
  if (def) levels.sort((a, b) => Number(b === def) - Number(a === def));
  return levels.map((level) => ({
    id: level,
    label: level,
    badge: level === def ? "model default" : undefined,
    description: EFFORT_TRADEOFF[level] ?? "Between faster and more thorough",
  }));
}
