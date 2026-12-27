import process from "node:process";
import { rylowUserAgent } from "@rylow/protocol";
import {
  type SearchResultItem,
  searchSignal,
  type WebSearchAdapter,
  type WebSearchAdapterOptions,
  type WebSearchInput,
  type WebSearchOutput,
} from "./types.js";

interface SearxngResultItem {
  title?: string;
  url?: string;
  content?: string;
  publishedDate?: string;
}

interface SearxngApiResponse {
  results?: SearxngResultItem[];
}

/**
 * SearXNG Search REST API adapter (self-hosted).
 * Normative reference: docs/blueprint/integrations/GITHUB_VERCEL_WEB.md §3
 */
export class SearxngSearchAdapter implements WebSearchAdapter {
  readonly name = "searxng";
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: WebSearchAdapterOptions = {}) {
    this.baseUrl = options.baseUrl ?? process.env.SEARXNG_URL ?? "http://localhost:8080";
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15000;
  }

  async search(input: WebSearchInput, signal?: AbortSignal): Promise<WebSearchOutput> {
    let finalQuery = input.query;
    if (input.site) {
      finalQuery += ` site:${input.site}`;
    }

    const trimmedBase = this.baseUrl.replace(/\/+$/, "");
    const url = new URL(`${trimmedBase}/search`);
    url.searchParams.set("q", finalQuery);
    url.searchParams.set("format", "json");

    if (input.recencyDays) {
      if (input.recencyDays <= 1) url.searchParams.set("time_range", "day");
      else if (input.recencyDays <= 7) url.searchParams.set("time_range", "week");
      else if (input.recencyDays <= 30) url.searchParams.set("time_range", "month");
      else if (input.recencyDays <= 365) url.searchParams.set("time_range", "year");
    }

    const combinedSignal = searchSignal(signal, this.timeoutMs);

    const res = await this.fetchFn(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": rylowUserAgent(),
      },
      signal: combinedSignal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`SearXNG Search API error (${res.status} ${res.statusText}): ${errText}`);
    }

    const json = (await res.json()) as SearxngApiResponse;
    const count = Math.min(input.maxResults ?? 5, 10);
    const rawResults = (json.results ?? []).slice(0, count);

    const results: SearchResultItem[] = rawResults.map((r) => ({
      title: r.title ?? "Untitled",
      url: r.url ?? "",
      snippet: r.content ?? "",
      published: r.publishedDate,
    }));

    return {
      provider: this.name,
      results,
    };
  }
}
