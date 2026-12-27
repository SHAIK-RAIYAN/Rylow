import { rylowUserAgent } from "@rylow/protocol";
import { decodeHtmlEntities } from "../fetch/html-to-md.js";
import type {
  SearchResultItem,
  WebSearchAdapter,
  WebSearchAdapterOptions,
  WebSearchInput,
  WebSearchOutput,
} from "./types.js";
import { searchSignal } from "./types.js";

const DDG_HTML_URL = "https://html.duckduckgo.com/html/";
const MAX_RESULTS = 10;

function decodeEntities(s: string): string {
  return decodeHtmlEntities(s);
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** DuckDuckGo wraps result links as //duckduckgo.com/l/?uddg=<encoded target>; unwrap them. */
function unwrapDdgUrl(href: string): string | undefined {
  const decoded = decodeEntities(href.trim());
  const absolute = decoded.startsWith("//") ? `https:${decoded}` : decoded;
  let url: URL;
  try {
    url = new URL(absolute, DDG_HTML_URL);
  } catch {
    return undefined;
  }
  const target = url.searchParams.get("uddg");
  if (target) {
    try {
      const t = new URL(target);
      return t.protocol === "http:" || t.protocol === "https:" ? t.toString() : undefined;
    } catch {
      return undefined;
    }
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  // Sponsored results go through duckduckgo.com/y.js; they are not organic results.
  if (url.hostname.endsWith("duckduckgo.com")) return undefined;
  return url.toString();
}

/**
 * Tolerant parser for the DuckDuckGo HTML endpoint: finds `a.result__a` anchors
 * (title + link) and the nearest following `.result__snippet`. Anything it cannot
 * read is skipped; it never throws on odd markup.
 */
export function parseDuckDuckGoHtml(html: string, max = MAX_RESULTS): SearchResultItem[] {
  const results: SearchResultItem[] = [];
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  const matches = [...html.matchAll(anchorRe)];
  for (let i = 0; i < matches.length && results.length < max; i++) {
    const m = matches[i];
    if (!m) continue;
    const attrs = m[1] ?? "";
    if (!/class\s*=\s*["'][^"']*\bresult__a\b/i.test(attrs)) continue;
    const href = /href\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1];
    if (!href) continue;
    const url = unwrapDdgUrl(href);
    if (!url) continue;
    const title = stripTags(m[2] ?? "");

    // Snippet: the next result__snippet anchor/element before the next result__a.
    const start = (m.index ?? 0) + m[0].length;
    const nextAnchor = matches.slice(i + 1).find((n) => /\bresult__a\b/.test(n[1] ?? ""));
    const end = nextAnchor?.index ?? html.length;
    const segment = html.slice(start, end);
    const snip =
      /class\s*=\s*["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|td|span)>/i.exec(
        segment,
      );
    results.push({ title: title || url, url, snippet: snip ? stripTags(snip[1] ?? "") : "" });
  }
  return results;
}

/**
 * Keyless fallback search backend (DuckDuckGo HTML endpoint). Results are labeled
 * with provider "duckduckgo". If the page layout changes or DuckDuckGo serves a
 * bot challenge, it fails with a clear error rather than returning nothing.
 */
export class DuckDuckGoSearchAdapter implements WebSearchAdapter {
  readonly name = "duckduckgo";
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;

  constructor(options: WebSearchAdapterOptions = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.baseUrl = options.baseUrl ?? DDG_HTML_URL;
  }

  async search(input: WebSearchInput, signal?: AbortSignal): Promise<WebSearchOutput> {
    const q = input.site ? `${input.query} site:${input.site}` : input.query;
    const url = new URL(this.baseUrl);
    url.searchParams.set("q", q);
    // DuckDuckGo only knows day, week, month and year; use the nearest one that covers the ask.
    if (input.recencyDays) {
      const d = input.recencyDays;
      url.searchParams.set("df", d <= 1 ? "d" : d <= 7 ? "w" : d <= 31 ? "m" : "y");
    }

    const res = await this.fetchFn(url.toString(), {
      method: "GET",
      headers: { Accept: "text/html", "User-Agent": rylowUserAgent() },
      signal: searchSignal(signal, this.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(
        `DuckDuckGo search failed (${res.status} ${res.statusText}). Set BRAVE_API_KEY, TAVILY_API_KEY, EXA_API_KEY or SEARXNG_URL for a keyed backend.`,
      );
    }
    const html = await res.text();
    const max = Math.min(input.maxResults ?? 5, MAX_RESULTS);
    const results = parseDuckDuckGoHtml(html, max);
    if (results.length === 0) {
      const noResults = /no\s+results/i.test(html);
      if (noResults) return { provider: this.name, results: [] };
      throw new Error(
        "DuckDuckGo returned a page with no parsable results (its layout may have changed, or it served a bot challenge). Configure a keyed search backend: BRAVE_API_KEY, TAVILY_API_KEY, EXA_API_KEY or SEARXNG_URL.",
      );
    }
    return { provider: this.name, results };
  }
}
