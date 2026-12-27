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

interface TavilyResultItem {
  title?: string;
  url?: string;
  content?: string;
  published_date?: string;
}

interface TavilyApiResponse {
  results?: TavilyResultItem[];
}

/**
 * Tavily Search REST API adapter.
 * Normative reference: docs/blueprint/integrations/GITHUB_VERCEL_WEB.md §3
 */
export class TavilySearchAdapter implements WebSearchAdapter {
  readonly name = "tavily";
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: WebSearchAdapterOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.TAVILY_API_KEY ?? "";
    this.baseUrl = options.baseUrl ?? "https://api.tavily.com/search";
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15000;
  }

  async search(input: WebSearchInput, signal?: AbortSignal): Promise<WebSearchOutput> {
    if (!this.apiKey) {
      throw new Error(
        "Tavily Search API key is missing. Set TAVILY_API_KEY in environment or configure web.searchProvider.",
      );
    }

    let finalQuery = input.query;
    if (input.site) {
      finalQuery += ` site:${input.site}`;
    }

    const count = Math.min(input.maxResults ?? 5, 10);
    const body: Record<string, unknown> = {
      api_key: this.apiKey,
      query: finalQuery,
      max_results: count,
      search_depth: "basic",
    };

    if (input.recencyDays && input.recencyDays <= 30) {
      body.days = input.recencyDays;
    }

    const combinedSignal = searchSignal(signal, this.timeoutMs);

    const res = await this.fetchFn(this.baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": rylowUserAgent(),
      },
      body: JSON.stringify(body),
      signal: combinedSignal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Tavily Search API error (${res.status} ${res.statusText}): ${errText}`);
    }

    const json = (await res.json()) as TavilyApiResponse;
    const rawResults = json.results ?? [];

    const results: SearchResultItem[] = rawResults.map((r) => ({
      title: r.title ?? "Untitled",
      url: r.url ?? "",
      snippet: r.content ?? "",
      published: r.published_date,
    }));

    return {
      provider: this.name,
      results,
    };
  }
}
