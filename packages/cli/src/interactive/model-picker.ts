import {
  type FreeKind,
  fetchOllamaModels,
  freeKindOf,
  getModelEffortInfo,
  type LocalServer,
  type ModelCatalog,
  type OpenRouterFreeModel,
  PAID_ORDER,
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

/** Short model id without the provider prefix. */
export function bareId(ref: string): string {
  const slash = ref.indexOf("/");
  return slash > 0 ? ref.slice(slash + 1) : ref;
}

/** "128k", "262k", "1M": window sizes people recognise (powers of two read as 128k, not 131k). */
export function formatWindow(tokens: number | null | undefined): string | undefined {
  if (!tokens || tokens <= 0) return undefined;
  if (tokens >= 1_000_000) {
    const m = tokens % 1_048_576 === 0 ? tokens / 1_048_576 : tokens / 1_000_000;
    return `${Math.round(m * 10) / 10}M`;
  }
  return tokens % 1024 === 0 ? `${tokens / 1024}k` : `${Math.round(tokens / 1000)}k`;
}

const num = (n: number): string => `${Math.round(n * 100) / 100}`;

/** "$2/$10" (USD per 1M tokens in/out); undefined when the catalog has no price. */
export function formatPriceShort(m: Pick<ModelInfo, "pricing">): string | undefined {
  const p = m.pricing;
  if (p?.inputPerM == null || p.outputPerM == null) return undefined;
  return `$${num(p.inputPerM)}/$${num(p.outputPerM)}`;
}

/** One-line description for plain lists: context, price, free tier. */
export function describeModel(m: ModelInfo): string {
  const parts = [formatWindow(m.contextWindow), formatPriceShort(m)];
  if (m.freeTier?.available) parts.push("free tier");
  return parts.filter((p): p is string => Boolean(p)).join(" · ");
}

/** What the model picker needs to know; everything is plain data so it is easy to test. */
export interface ModelPickerInput {
  catalog: ModelCatalog;
  registry: ProviderRegistry;
  current?: string | undefined;
  /** Refs used lately, newest first. */
  recent?: readonly string[] | undefined;
  /** Providers whose key resolves (env, keychain, file). */
  ready: ReadonlySet<string>;
  /** Local servers found by the detector. */
  local?: readonly LocalServer[] | undefined;
  /** Free tool-capable OpenRouter models (cached list). */
  openRouterFree?: readonly OpenRouterFreeModel[] | undefined;
  /** Only this provider's models. */
  provider?: string | undefined;
}

type Group = "Recent" | "Ready" | "Free" | "Not connected";

interface Row {
  ref: string;
  providerId: string;
  providerName: string;
  label: string;
  context?: number | null | undefined;
  price?: string | undefined;
  free?: FreeKind | undefined;
  local: boolean;
  connected: boolean;
  tools?: boolean | undefined;
  recommended: boolean;
  /** Seeded or live window known to the catalog. */
  known: boolean;
}

/** The id of the extra "more free models" row (opens /connect for OpenRouter). */
export const CONNECT_OPENROUTER_ID = "connect:openrouter";

function metaOf(row: Row): string {
  const ctx = formatWindow(row.context);
  const parts: Array<string | undefined> = [];
  if (row.local) parts.push("local", ctx);
  else if (row.free === "free") parts.push(ctx, "free");
  else if (row.free === "free-tier") parts.push(ctx, "free tier");
  else parts.push(ctx, row.price);
  if (!row.connected && row.free) parts.push("connect");
  return parts.filter((p): p is string => Boolean(p)).join(" · ");
}

/**
 * Rows for the /model picker, grouped Recent, Ready (connected and local), Free (free models
 * and free tiers, connected or not), Not connected (paid, no key). Each model appears once.
 * One compact row per model: its name, then dim "128k · free", "1M · $2/$10" or "local".
 * A "no tools" warning shows only when the catalog or the server says so.
 */
export function buildModelPicker(input: ModelPickerInput): SelectorItem<string>[] {
  const { catalog, registry, ready } = input;
  const rows = new Map<string, Row>();
  const add = (row: Row) => {
    if (!rows.has(row.ref)) rows.set(row.ref, row);
  };

  for (const def of registry.list()) {
    if (def.id === "gemini" || def.authType === "none") continue;
    if (input.provider && def.id !== input.provider) continue;
    const recommended = catalog.defaultFor(def.id);
    for (const m of catalog.pickerModels(def.id)) {
      if (!m.ref) continue;
      add({
        ref: m.ref,
        providerId: def.id,
        providerName: def.name,
        label: bareId(m.ref),
        context: m.contextWindow,
        price: formatPriceShort(m),
        free: freeKindOf(m.ref, { registry, catalog }),
        local: false,
        connected: ready.has(def.id),
        tools: m.caps?.tools === false ? false : undefined,
        recommended: m.ref === recommended,
        known: true,
      });
    }
  }

  const openrouter = registry.get("openrouter");
  if (openrouter && (!input.provider || input.provider === "openrouter")) {
    for (const m of input.openRouterFree ?? []) {
      add({
        ref: m.ref,
        providerId: "openrouter",
        providerName: openrouter.name,
        label: m.id,
        context: m.contextWindow,
        free: "free",
        local: false,
        connected: ready.has("openrouter"),
        recommended: false,
        known: true,
      });
    }
  }

  for (const server of input.local ?? []) {
    if (input.provider && server.providerId !== input.provider) continue;
    for (const m of server.models) {
      if (m.embedding) continue;
      add({
        ref: m.ref,
        providerId: server.providerId,
        providerName: server.name,
        label: m.id,
        context: m.contextWindow,
        local: true,
        free: "local",
        connected: true,
        tools: m.tools === false ? false : undefined,
        recommended: false,
        known: true,
      });
    }
  }

  const groupOf = (row: Row): Group => {
    if (row.local) return "Ready";
    if (row.free) return "Free";
    return row.connected ? "Ready" : "Not connected";
  };
  const providerRank = (id: string): number => {
    const i = PAID_ORDER.indexOf(id);
    return i === -1 ? PAID_ORDER.length : i;
  };
  const sortRows = (a: Row, b: Row): number =>
    Number(b.local) - Number(a.local) ||
    Number(b.connected) - Number(a.connected) ||
    providerRank(a.providerId) - providerRank(b.providerId) ||
    Number(b.recommended) - Number(a.recommended) ||
    (b.context ?? 0) - (a.context ?? 0) ||
    a.label.localeCompare(b.label);

  const recent = [...(input.recent ?? [])];
  if (input.current) {
    const at = recent.indexOf(input.current);
    if (at !== -1) recent.splice(at, 1);
    recent.unshift(input.current);
  }
  const recentRows = recent
    .slice(0, 4)
    .map((ref) => rows.get(ref))
    .filter((r): r is Row => Boolean(r));
  const recentSet = new Set(recentRows.map((r) => r.ref));

  const toItem = (row: Row, group: Group): SelectorItem<string> => ({
    id: row.ref,
    label: row.label,
    ...(row.ref === input.current ? { badge: "current" } : {}),
    description: metaOf(row),
    group,
    ...(row.tools === false ? { warn: "no tools" } : {}),
    keywords: [
      row.providerId,
      row.providerName,
      row.ref,
      row.local ? "local" : "",
      row.free ? "free" : "",
      row.tools === false ? "" : "tools",
    ]
      .filter(Boolean)
      .join(" "),
  });

  const items: SelectorItem<string>[] = recentRows.map((r) => toItem(r, "Recent"));
  const rest = [...rows.values()].filter((r) => !recentSet.has(r.ref));
  for (const group of ["Ready", "Free", "Not connected"] as const) {
    const inGroup = rest.filter((r) => groupOf(r) === group).sort(sortRows);
    items.push(...inGroup.map((r) => toItem(r, group)));
    if (group === "Free" && !input.provider && !ready.has("openrouter") && openrouter) {
      items.push({
        id: CONNECT_OPENROUTER_ID,
        label: "More free models",
        description: "OpenRouter · connect to list them",
        group: "Free",
        keywords: "openrouter free connect",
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
