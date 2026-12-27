import type { WebFetchOutput } from "./types.js";

export interface CacheEntry {
  data: WebFetchOutput;
  cachedAt: number;
}

const DEFAULT_MAX_ENTRIES = 100;

export class WebFetchCache {
  private readonly store = new Map<string, CacheEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(ttlMs: number = 15 * 60 * 1000, maxEntries: number = DEFAULT_MAX_ENTRIES) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  get(key: string): WebFetchOutput | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() - entry.cachedAt > this.ttlMs) {
      this.store.delete(key);
      return null;
    }
    // Most recently used goes last.
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.data;
  }

  set(key: string, data: WebFetchOutput): void {
    const now = Date.now();
    for (const [k, v] of this.store) {
      if (now - v.cachedAt > this.ttlMs) this.store.delete(k);
    }
    this.store.delete(key);
    this.store.set(key, { data, cachedAt: now });
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}
