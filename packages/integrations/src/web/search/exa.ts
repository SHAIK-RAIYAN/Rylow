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

interface ExaResultItem {
  title?: string;
  url?: string;
  text?: string;
  publishedDate?: string;
}

interface ExaApiResponse {
  results?: ExaResultItem[];
}

/**
 * Exa Search REST API adapter.
 * Normative reference: docs/blueprint/integrations/GITHUB_VERCEL_WEB.md §3
 */
export class ExaSearchAdapter implements WebSearchAdapter {
  readonly name = "exa";
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: WebSearchAdapterOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.EXA_API_KEY ?? "";
    this.baseUrl = options.baseUrl ?? "https://api.exa.ai/search";
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15000;
  }

  async search(input: WebSearchInput, signal?: AbortSignal): Promise<WebSearchOutput> {
    if (!this.apiKey) {
      throw new Error(
        "Exa Search API key is missing. Set EXA_API_KEY in environment or configure web.searchProvider.",
      );
    }

    const count = Math.min(input.maxResults ?? 5, 10);
    const body: Record<string, unknown> = {
      query: input.query,
      numResults: count,
      contents: {
        text: { maxCharacters: 1000 },
      },
    };

    if (input.site) {
      body.includeDomains = [input.site];
    }

    if (input.recencyDays) {
      const pastDate = new Date();
      pastDate.setDate(pastDate.getDate() - input.recencyDays);
      body.startPublishedDate = pastDate.toISOString();
    }

    const combinedSignal = searchSignal(signal, this.timeoutMs);

    const res = await this.fetchFn(this.baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-api-key": this.apiKey,
        "User-Agent": rylowUserAgent(),
      },
      body: JSON.stringify(body),
      signal: combinedSignal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Exa Search API error (${res.status} ${res.statusText}): ${errText}`);
    }

    const json = (await res.json()) as ExaApiResponse;
    const rawResults = json.results ?? [];

    const results: SearchResultItem[] = rawResults.map((r) => ({
      title: r.title ?? "Untitled",
      url: r.url ?? "",
      snippet: r.text ?? "",
      published: r.publishedDate,
    }));

    return {
      provider: this.name,
      results,
    };
  }
}
