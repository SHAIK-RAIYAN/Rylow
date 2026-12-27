import type { ToolContract } from "@rylow/protocol";
import { wrapUntrusted } from "../../untrusted.js";
import { WebFetchCache } from "./cache.js";
import { fetchUrl } from "./fetcher.js";
import {
  type WebFetchInput,
  type WebFetchOptions,
  type WebFetchOutput,
  type WebFetchToolOutput,
  webFetchInputSchema,
  webFetchToolOutputSchema,
} from "./types.js";

export * from "./cache.js";
export * from "./fetcher.js";
export * from "./html-to-md.js";
export * from "./pinned-fetch.js";
export * from "./ssrf.js";
export * from "./types.js";

/**
 * Wraps fetched web content in an untrusted boundary.
 * Normative reference: docs/blueprint/integrations/GITHUB_VERCEL_WEB.md §4
 */
export function wrapFetchOutput(output: WebFetchOutput): string {
  let host = "unknown";
  try {
    host = new URL(output.finalUrl || output.url).host;
  } catch {
    host = "unknown";
  }

  return wrapUntrusted(`web_fetch:${host}`, output.content);
}

export interface WebFetchToolRegistration {
  contract: ToolContract<WebFetchInput, WebFetchToolOutput>;
  execute: (input: WebFetchInput, signal?: AbortSignal) => Promise<WebFetchToolOutput>;
}

/**
 * Creates the canonical `web_fetch` tool contract (R2, concurrencySafe: true).
 */
export function createWebFetchTool(
  options: WebFetchOptions = {},
  cache?: WebFetchCache,
): WebFetchToolRegistration {
  const contract: ToolContract<WebFetchInput, WebFetchToolOutput> = {
    name: "web_fetch",
    description:
      "Fetch the content of an HTTP/HTTPS URL and convert HTML to clean Markdown with SSRF protection.",
    risk: "R2",
    concurrencySafe: true,
    inputSchema: webFetchInputSchema,
    outputSchema: webFetchToolOutputSchema,
  };

  const sharedCache = cache ?? new WebFetchCache();

  const execute = async (
    input: WebFetchInput,
    signal?: AbortSignal,
  ): Promise<WebFetchToolOutput> => {
    const output = await fetchUrl(input, options, signal, sharedCache);
    const wrappedContent = wrapFetchOutput(output);

    return {
      ...output,
      content: wrappedContent,
      wrappedContent,
    };
  };

  return {
    contract,
    execute,
  };
}
