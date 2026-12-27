import { z } from "zod";

export const webSearchInputSchema = z.object({
  query: z.string().min(1, "Search query must not be empty"),
  maxResults: z.number().int().min(1).max(10).optional().default(5),
  recencyDays: z.number().int().positive().optional(),
  site: z.string().optional(),
});

export type WebSearchInput = z.infer<typeof webSearchInputSchema>;

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
  published?: string | undefined;
}

export interface WebSearchOutput {
  provider: string;
  results: SearchResultItem[];
}

export const webSearchOutputSchema = z.object({
  content: z.string(),
  provider: z.string(),
  results: z.array(
    z.object({
      title: z.string(),
      url: z.string(),
      snippet: z.string(),
      published: z.string().optional(),
    }),
  ),
});

export interface WebSearchAdapter {
  readonly name: string;
  search(input: WebSearchInput, signal?: AbortSignal): Promise<WebSearchOutput>;
}

export interface WebSearchAdapterOptions {
  apiKey?: string | undefined;
  baseUrl?: string | undefined;
  fetchFn?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
}

/** Caller abort and timeout together: the timeout still applies when a caller signal is given. */
export function searchSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
