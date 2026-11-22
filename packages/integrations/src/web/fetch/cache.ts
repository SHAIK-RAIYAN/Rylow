import type { WebFetchOutput } from "./types.js";

export interface CacheEntry {
  data: WebFetchOutput;
  cachedAt: number;
}

export class WebFetchCache {
  private readonly store = new Map<string, CacheEntry>();
  private readonly ttlMs: number;

  constructor(ttlMs: number = 15 * 60 * 1000) {
    this.ttlMs = ttlMs;
  }

  get(url: string): WebFetchOutput | null {
    const entry = this.store.get(url);
    if (!entry) return null;
    if (Date.now() - entry.cachedAt > this.ttlMs) {
      this.store.delete(url);
      return null;
    }
    return entry.data;
  }

  set(url: string, data: WebFetchOutput): void {
    this.store.set(url, {
      data,
      cachedAt: Date.now(),
    });
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}
