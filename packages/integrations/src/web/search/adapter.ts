import process from "node:process";
import { redactSecrets } from "@rylow/core";
import type { ToolContract } from "@rylow/protocol";
import { wrapUntrusted } from "../../untrusted.js";
import { BraveSearchAdapter } from "./brave.js";
import { DuckDuckGoSearchAdapter } from "./duckduckgo.js";
import { ExaSearchAdapter } from "./exa.js";
import { SearxngSearchAdapter } from "./searxng.js";
import { TavilySearchAdapter } from "./tavily.js";
import {
  type WebSearchAdapter,
  type WebSearchAdapterOptions,
  type WebSearchInput,
  type WebSearchOutput,
  webSearchInputSchema,
  webSearchOutputSchema,
} from "./types.js";

export interface ResolveSearchAdapterOptions {
  provider?: "auto" | "brave" | "tavily" | "exa" | "searxng" | string | undefined;
  apiKey?: string | undefined;
  searxngUrl?: string | null | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  fetchFn?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
}

/**
 * Resolves the appropriate search adapter based on settings and available API keys.
 * Normative reference: docs/blueprint/integrations/GITHUB_VERCEL_WEB.md §3
 */
export function resolveSearchAdapter(
  options: ResolveSearchAdapterOptions = {},
): WebSearchAdapter | null {
  const env = options.env ?? process.env;
  const requestedProvider = options.provider ?? "auto";
  const adapterOptions: WebSearchAdapterOptions = {
    apiKey: options.apiKey,
    fetchFn: options.fetchFn,
    timeoutMs: options.timeoutMs,
  };

  if (requestedProvider === "duckduckgo") {
    return new DuckDuckGoSearchAdapter(adapterOptions);
  }
  // Explicit providers read their key from the injected env, not only process.env.
  if (requestedProvider === "brave") {
    return new BraveSearchAdapter({
      ...adapterOptions,
      apiKey: options.apiKey ?? env.BRAVE_API_KEY,
    });
  }
  if (requestedProvider === "tavily") {
    return new TavilySearchAdapter({
      ...adapterOptions,
      apiKey: options.apiKey ?? env.TAVILY_API_KEY,
    });
  }
  if (requestedProvider === "exa") {
    return new ExaSearchAdapter({ ...adapterOptions, apiKey: options.apiKey ?? env.EXA_API_KEY });
  }
  if (requestedProvider === "searxng") {
    return new SearxngSearchAdapter({
      ...adapterOptions,
      baseUrl: options.searxngUrl ?? env.SEARXNG_URL,
    });
  }

  // "auto": prioritize brave -> tavily -> exa -> searxng
  if (options.apiKey || env.BRAVE_API_KEY) {
    return new BraveSearchAdapter({
      ...adapterOptions,
      apiKey: options.apiKey || env.BRAVE_API_KEY,
    });
  }
  if (env.TAVILY_API_KEY) {
    return new TavilySearchAdapter({
      ...adapterOptions,
      apiKey: env.TAVILY_API_KEY,
    });
  }
  if (env.EXA_API_KEY) {
    return new ExaSearchAdapter({
      ...adapterOptions,
      apiKey: env.EXA_API_KEY,
    });
  }
  if (options.searxngUrl || env.SEARXNG_URL) {
    return new SearxngSearchAdapter({
      ...adapterOptions,
      baseUrl: options.searxngUrl ?? env.SEARXNG_URL,
    });
  }

  return null;
}

/**
 * Wraps search output in an untrusted boundary with secret redaction.
 * Normative reference: docs/blueprint/integrations/GITHUB_VERCEL_WEB.md §3
 */
export function wrapSearchOutput(provider: string, output: WebSearchOutput): string {
  const cleanResults = output.results.map((r) => ({
    title: redactSecrets(r.title),
    url: r.url,
    snippet: redactSecrets(r.snippet),
    ...(r.published ? { published: r.published } : {}),
  }));

  const jsonStr = JSON.stringify({ provider, results: cleanResults }, null, 2);
  return wrapUntrusted(`web_search:${provider}`, jsonStr);
}

export interface WebSearchToolOutput {
  content: string;
  provider: string;
  results: WebSearchOutput["results"];
}

export interface WebSearchToolRegistration {
  contract: ToolContract<WebSearchInput, WebSearchToolOutput>;
  execute: (input: WebSearchInput, signal?: AbortSignal) => Promise<WebSearchToolOutput>;
}

/**
 * Creates the canonical `web_search` tool contract (R2, concurrencySafe: true).
 */
export function createWebSearchTool(adapter: WebSearchAdapter): WebSearchToolRegistration {
  const contract: ToolContract<WebSearchInput, WebSearchToolOutput> = {
    name: "web_search",
    description:
      "Search the web for current information, documentation, and technical references. " +
      "Returns top matching results with titles, URLs, and snippet extracts.",
    risk: "R2",
    concurrencySafe: true,
    inputSchema: webSearchInputSchema,
    outputSchema: webSearchOutputSchema,
  };

  const execute = async (
    input: WebSearchInput,
    signal?: AbortSignal,
  ): Promise<WebSearchToolOutput> => {
    // Threat mitigation T-SE-4: scan search query for secrets/keys
    const redacted = redactSecrets(input.query);
    if (redacted !== input.query) {
      throw new Error("POLICY_SECRET_IN_URL: Secret or credential detected in search query");
    }

    const output = await adapter.search(input, signal);
    const wrapped = wrapSearchOutput(adapter.name, output);

    return {
      content: wrapped,
      provider: adapter.name,
      results: output.results,
    };
  };

  return {
    contract,
    execute,
  };
}
