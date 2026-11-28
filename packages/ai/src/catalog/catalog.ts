import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ModelInfo, SeedCatalog } from "@rylow/protocol";
import { normalizeModelInfo, SeedCatalogSchema } from "@rylow/protocol";
import { ProviderRegistry } from "../registry.js";
import { checkCatalogFreshness, SEED_CATALOG } from "./seed.js";

export type CatalogRole = "main" | "plan" | "subagent" | "review" | "summarize" | "title";

export interface CatalogCacheEntry {
  fetchedAt: number;
  models: ModelInfo[];
}

export interface CatalogCacheData {
  version: 1;
  providers: Record<string, CatalogCacheEntry>;
}

export interface CatalogRefreshOptions {
  force?: boolean | undefined;
  offline?: boolean | undefined;
  cachePath?: string | undefined;
  refreshHours?: number | undefined;
  remoteCatalog?: SeedCatalog | undefined;
}

export class ModelCatalog {
  private seedModels: Map<string, ModelInfo> = new Map();
  private remoteModels: Map<string, ModelInfo> = new Map();
  private liveModels: Map<string, ModelInfo> = new Map();
  private userOverrides: Map<string, Partial<ModelInfo>> = new Map();
  private discoveredProviders: Set<string> = new Set();
  private registry: ProviderRegistry;
  private defaultCachePath: string;

  constructor(options?: {
    registry?: ProviderRegistry | undefined;
    cachePath?: string | undefined;
    seed?: SeedCatalog | undefined;
  }) {
    this.registry = options?.registry ?? new ProviderRegistry();
    this.defaultCachePath =
      options?.cachePath ?? path.join(os.homedir(), ".rylow", "cache", "catalog.json");

    const seed = options?.seed ?? SEED_CATALOG;
    for (const m of seed.models) {
      if (m.ref) {
        this.seedModels.set(m.ref, m);
      }
    }
  }

  /**
   * Returns a merged ModelInfo for the given ref, following precedence:
   * 1. User settings / overrides (always wins; source: "user")
   * 2. Live discovery (source: "live")
   * 3. Remote catalog (source: "remote")
   * 4. Seed catalog (source: "seed")
   */
  getModel(ref: string): ModelInfo | undefined {
    const seed = this.seedModels.get(ref);
    const remote = this.remoteModels.get(ref);
    const live = this.liveModels.get(ref);
    const user = this.userOverrides.get(ref);

    if (!seed && !remote && !live && !user) {
      return undefined;
    }

    // Base from seed or live or remote
    const base: ModelInfo = seed
      ? { ...seed }
      : live
        ? { ...live }
        : remote
          ? { ...remote }
          : normalizeModelInfo({ ref });

    // Merge remote (updates pricing, freeTier, caps)
    if (remote) {
      if (remote.pricing !== undefined) base.pricing = remote.pricing;
      if (remote.freeTier !== undefined) base.freeTier = remote.freeTier;
      if (remote.caps) base.caps = { ...base.caps, ...remote.caps };
      base.source = "remote";
    }

    // Merge live (decides availability, updates contextWindow, maxOutput, caps)
    if (live) {
      base.availability = "listed";
      if (live.contextWindow !== null) base.contextWindow = live.contextWindow;
      if (live.maxOutput !== null) base.maxOutput = live.maxOutput;
      if (live.caps) base.caps = { ...base.caps, ...live.caps };
      if (live.pricing !== null && live.pricing !== undefined) {
        base.pricing = live.pricing;
      }
      if (live.freeTier !== null && live.freeTier !== undefined) {
        base.freeTier = live.freeTier;
      }
      base.source = "live";
    } else if (live === undefined && this.isProviderDiscovered(base.provider ?? "")) {
      // Provider was discovered via live list, but this model was not in it
      base.availability = "not-listed";
    }

    // Merge user overrides (highest priority)
    if (user) {
      if (user.displayName !== undefined) base.displayName = user.displayName;
      if (user.contextWindow !== undefined) base.contextWindow = user.contextWindow;
      if (user.maxOutput !== undefined) base.maxOutput = user.maxOutput;
      if (user.family !== undefined) base.family = user.family;
      if (user.caps !== undefined) base.caps = { ...base.caps, ...user.caps };
      if (user.pricing !== undefined) base.pricing = user.pricing;
      if (user.freeTier !== undefined) base.freeTier = user.freeTier;
      if (user.availability !== undefined) base.availability = user.availability;
      base.source = "user";
    }

    return base;
  }

  /**
   * Lists all models merged according to precedence.
   */
  listModels(options?: {
    provider?: string | undefined;
    includeUnlisted?: boolean | undefined;
  }): ModelInfo[] {
    const refs = new Set<string>();
    for (const r of this.seedModels.keys()) refs.add(r);
    for (const r of this.remoteModels.keys()) refs.add(r);
    for (const r of this.liveModels.keys()) refs.add(r);
    for (const r of this.userOverrides.keys()) refs.add(r);

    const result: ModelInfo[] = [];
    for (const ref of refs) {
      const model = this.getModel(ref);
      if (!model) continue;

      if (options?.provider && model.provider !== options.provider) {
        continue;
      }

      if (!options?.includeUnlisted && model.availability === "not-listed") {
        continue;
      }

      result.push(model);
    }

    return result.sort((a, b) => (a.ref ?? "").localeCompare(b.ref ?? ""));
  }

  /**
   * Returns the preferred default model ref ("provider/model") for a provider ID.
   */
  defaultFor(providerId: string): string | undefined {
    const normalized = providerId.toLowerCase() === "gemini" ? "google" : providerId.toLowerCase();
    const preferredRefs: Record<string, string> = {
      openai: "openai/gpt-5.3-codex",
      anthropic: "anthropic/claude-sonnet-5-5",
      google: "google/gemini-3.8-flash",
      xai: "xai/grok-4.7",
      deepseek: "deepseek/deepseek-v4-pro",
      zai: "zai/glm-5.2",
      moonshot: "moonshot/kimi-for-coding",
    };

    const preferred = preferredRefs[normalized];
    if (preferred && this.getModel(preferred)) {
      return preferred;
    }

    for (const model of this.seedModels.values()) {
      if (model.provider === normalized && model.ref) {
        return model.ref;
      }
    }

    const listed = this.listModels({ provider: normalized });
    return listed[0]?.ref;
  }

  /**
   * Sets user model overrides (from ~/.rylow/settings.json).
   */
  setUserOverrides(overrides: Record<string, Partial<ModelInfo>>): void {
    this.userOverrides.clear();
    for (const [ref, data] of Object.entries(overrides)) {
      this.userOverrides.set(ref, data);
    }
  }

  /**
   * Applies live discovery models for a provider.
   */
  applyLiveModels(providerId: string, models: ModelInfo[]): void {
    this.discoveredProviders.add(providerId);
    // Remove previous live models for this provider
    for (const [ref, m] of Array.from(this.liveModels.entries())) {
      if (m.provider === providerId || ref.startsWith(`${providerId}/`)) {
        this.liveModels.delete(ref);
      }
    }

    for (const m of models) {
      const normalized = normalizeModelInfo(m as unknown as Record<string, unknown>);
      const targetRef = normalized.ref ?? `${providerId}/${normalized.id ?? "unknown"}`;
      this.liveModels.set(targetRef, {
        ...normalized,
        ref: targetRef,
        provider: normalized.provider || providerId,
        availability: "listed",
        source: "live",
      });
    }
  }

  /**
   * Applies remote catalog updates (validated against schema).
   */
  applyRemoteCatalog(remote: SeedCatalog): void {
    const validated = SeedCatalogSchema.parse(remote);
    for (const m of validated.models) {
      if (m.ref) {
        this.remoteModels.set(m.ref, {
          ...m,
          source: "remote",
        });
      }
    }
  }

  /**
   * Refreshes model catalog for a specific provider or all configured providers.
   */
  async refresh(
    providerId?: string,
    options: CatalogRefreshOptions = {},
  ): Promise<{ refreshed: string[]; count: number }> {
    const isOffline = options.offline || process.env.RYLOW_OFFLINE === "1";
    const cachePath = options.cachePath ?? this.defaultCachePath;
    const refreshHours = options.refreshHours ?? 168; // 1 week default

    // If remote catalog provided, apply it
    if (options.remoteCatalog) {
      this.applyRemoteCatalog(options.remoteCatalog);
    }

    // If offline, load from cache and return without network requests
    if (isOffline) {
      await this.loadCache(cachePath);
      return { refreshed: [], count: this.listModels({ provider: providerId }).length };
    }

    const providersToRefresh = providerId ? [providerId] : this.registry.list().map((p) => p.id);

    const cacheData = this.readCacheFile(cachePath);
    const now = Date.now();
    const refreshedProviders: string[] = [];

    for (const pid of providersToRefresh) {
      const cacheEntry = cacheData.providers[pid];
      const isFresh =
        cacheEntry && !options.force && now - cacheEntry.fetchedAt < refreshHours * 3600 * 1000;

      if (isFresh) {
        // Use cached models
        this.applyLiveModels(pid, cacheEntry.models);
        continue;
      }

      // Try live discovery for provider
      const provider = this.registry.get(pid);
      if (!provider) continue;

      try {
        let models: ModelInfo[] = [];

        // Check if provider has native discovery (e.g. Ollama)
        if (pid === "ollama") {
          const { fetchOllamaModels } = await import("../providers/ollama.js");
          const ollamaModels = await fetchOllamaModels(provider.baseUrl);
          models = ollamaModels.map((m) =>
            normalizeModelInfo(m as unknown as Record<string, unknown>),
          );
        } else if (
          typeof (
            provider as unknown as {
              listModels?: () => Promise<ModelInfo[]>;
            }
          ).listModels === "function"
        ) {
          models = await (
            provider as unknown as { listModels: () => Promise<ModelInfo[]> }
          ).listModels();
        }

        if (models.length > 0) {
          this.applyLiveModels(pid, models);
          cacheData.providers[pid] = {
            fetchedAt: now,
            models,
          };
          refreshedProviders.push(pid);
        }
      } catch {
        // Live discovery failures are non-fatal; fall back to cache/seed
        if (cacheEntry) {
          this.applyLiveModels(pid, cacheEntry.models);
        }
      }
    }

    // Atomically write updated cache
    await this.writeCacheFile(cachePath, cacheData);

    return {
      refreshed: refreshedProviders,
      count: this.listModels({ provider: providerId }).length,
    };
  }

  /**
   * Computes effective context window according to MODEL_CATALOG.md §8:
   * effectiveWindow = min(contextWindow ?? unknownWindowDefault, settingsMaxTokens ?? Infinity)
   */
  getEffectiveWindow(
    ref: string,
    settingsMaxTokens?: number | null,
    unknownDefault = 32768,
  ): { effectiveWindow: number; isUnknown: boolean } {
    const model = this.getModel(ref);
    const isUnknown = !model || model.contextWindow === null;
    const modelWindow = model?.contextWindow ?? unknownDefault;
    const maxTokensCap =
      settingsMaxTokens !== undefined && settingsMaxTokens !== null ? settingsMaxTokens : 200000; // default cap 200k tokens per §8

    const effectiveWindow = Math.min(modelWindow, maxTokensCap);
    return { effectiveWindow, isUnknown };
  }

  /**
   * Resolves the model ref to use for a given role according to ROUTING_AND_BUDGETS.md §2:
   * main -> model.main
   * plan -> model.plan ?? main
   * subagent -> model.subagent ?? main
   * review -> model.review ?? main
   * summarize -> model.summarize ?? cheapest in same provider with contextWindow >= 64k & jsonSchema, else main
   * title -> model.title ?? summarize
   */
  resolveRoleModel(
    role: CatalogRole,
    configuredRoles: Partial<Record<CatalogRole, string>> = {},
  ): string {
    const mainRef = configuredRoles.main ?? "mock/echo";

    if (role === "main") return mainRef;
    if (role === "plan") return configuredRoles.plan ?? mainRef;
    if (role === "subagent") return configuredRoles.subagent ?? mainRef;
    if (role === "review") return configuredRoles.review ?? mainRef;

    if (role === "summarize") {
      if (configuredRoles.summarize) return configuredRoles.summarize;

      // Find cheapest model from the same provider as main
      const mainModel = this.getModel(mainRef);
      if (mainModel) {
        const sameProviderModels = this.listModels({
          provider: mainModel.provider,
        }).filter(
          (m) =>
            m.caps.jsonSchema &&
            (m.contextWindow === null || (m.contextWindow ?? 0) >= 64000) &&
            m.ref !== mainRef,
        );

        if (sameProviderModels.length > 0) {
          // Sort by input pricing (cheapest first)
          sameProviderModels.sort((a, b) => {
            const priceA = a.pricing?.inputPerM ?? Infinity;
            const priceB = b.pricing?.inputPerM ?? Infinity;
            return priceA - priceB;
          });
          const candidate = sameProviderModels[0];
          if (candidate?.ref) {
            return candidate.ref;
          }
        }
      }
      return mainRef;
    }

    if (role === "title") {
      return configuredRoles.title ?? this.resolveRoleModel("summarize", configuredRoles);
    }

    return mainRef;
  }

  /**
   * Checks catalog freshness per MC-1.
   */
  checkFreshness(
    maxDays = 120,
    referenceDate = new Date(),
  ): { ok: boolean; staleModels: string[] } {
    return checkCatalogFreshness(
      {
        schemaVersion: 1,
        generatedAt: "2026-11-15",
        models: Array.from(this.seedModels.values()),
      },
      maxDays,
      referenceDate,
    );
  }

  private isProviderDiscovered(providerId: string): boolean {
    return this.discoveredProviders.has(providerId);
  }

  private readCacheFile(cachePath: string): CatalogCacheData {
    try {
      if (fs.existsSync(cachePath)) {
        const raw = fs.readFileSync(cachePath, "utf-8");
        return JSON.parse(raw) as CatalogCacheData;
      }
    } catch {
      // ignore read error
    }
    return { version: 1, providers: {} };
  }

  private async writeCacheFile(cachePath: string, data: CatalogCacheData): Promise<void> {
    try {
      const dir = path.dirname(cachePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmpPath = `${cachePath}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf-8");
      fs.renameSync(tmpPath, cachePath);
    } catch {
      // cache write errors are non-fatal
    }
  }

  async loadCache(cachePath: string): Promise<boolean> {
    try {
      const cacheData = this.readCacheFile(cachePath);
      for (const [providerId, entry] of Object.entries(cacheData.providers)) {
        this.applyLiveModels(providerId, entry.models);
      }
      return true;
    } catch {
      return false;
    }
  }
}

export const defaultModelCatalog = new ModelCatalog();
