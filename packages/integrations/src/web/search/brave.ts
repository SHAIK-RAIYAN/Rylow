import process from "node:process";
import { rylowUserAgent } from "@rylow/protocol";
import { decodeHtmlEntities } from "../fetch/html-to-md.js";
import {
  type SearchResultItem,
  searchSignal,
  type WebSearchAdapter,
  type WebSearchAdapterOptions,
  type WebSearchInput,
  type WebSearchOutput,
} from "./types.js";

/** Brave marks matches with <strong> and escapes entities; the model should see plain text. */
function stripMarkup(s: string): string {
  return decodeHtmlEntities(s.replace(/<[^>]*>/g, "")).trim();
}

interface BraveWebResult {
  title?: string;
  url?: string;
  description?: string;
  page_age?: string;
}

interface BraveSearchApiResponse {
  web?: {
    results?: BraveWebResult[];
  };
}

/**
 * Brave Search REST API adapter.
 * Normative reference: docs/blueprint/integrations/GITHUB_VERCEL_WEB.md §3
 */
export class BraveSearchAdapter implements WebSearchAdapter {
  readonly name = "brave";
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: WebSearchAdapterOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.BRAVE_API_KEY ?? "";
    this.baseUrl = options.baseUrl ?? "https://api.search.brave.com/res/v1/web/search";
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15000;
  }

  async search(input: WebSearchInput, signal?: AbortSignal): Promise<WebSearchOutput> {
    if (!this.apiKey) {
      throw new Error(
        "Brave Search API key is missing. Set BRAVE_API_KEY in environment or configure web.searchProvider.",
      );
    }

    let finalQuery = input.query;
    if (input.site) {
      finalQuery += ` site:${input.site}`;
    }

    const count = Math.min(input.maxResults ?? 5, 10);
    const url = new URL(this.baseUrl);
    url.searchParams.set("q", finalQuery);
    url.searchParams.set("count", String(count));

    if (input.recencyDays) {
      if (input.recencyDays <= 1) url.searchParams.set("freshness", "pd");
      else if (input.recencyDays <= 7) url.searchParams.set("freshness", "pw");
      else if (input.recencyDays <= 30) url.searchParams.set("freshness", "pm");
      else if (input.recencyDays <= 365) url.searchParams.set("freshness", "py");
    }

    const combinedSignal = searchSignal(signal, this.timeoutMs);

    const res = await this.fetchFn(url.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Subscription-Token": this.apiKey,
        "User-Agent": rylowUserAgent(),
      },
      signal: combinedSignal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Brave Search API error (${res.status} ${res.statusText}): ${errText}`);
    }

    const json = (await res.json()) as BraveSearchApiResponse;
    const rawResults = json.web?.results ?? [];

    const results: SearchResultItem[] = rawResults.map((r) => ({
      title: stripMarkup(r.title ?? "Untitled"),
      url: r.url ?? "",
      snippet: stripMarkup(r.description ?? ""),
      published: r.page_age,
    }));

    return {
      provider: this.name,
      results,
    };
  }
}
