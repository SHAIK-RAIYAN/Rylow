import { z } from "zod";

export const webFetchFormatSchema = z.enum(["markdown", "text", "raw"]);
export type WebFetchFormat = z.infer<typeof webFetchFormatSchema>;

export const webFetchInputSchema = z.object({
  url: z.string().url("Must be a valid HTTP/HTTPS URL"),
  format: webFetchFormatSchema.optional().default("markdown"),
  maxBytes: z.number().int().positive().optional().default(200000),
});

export type WebFetchInput = z.infer<typeof webFetchInputSchema>;

export const webFetchOutputSchema = z.object({
  url: z.string(),
  finalUrl: z.string(),
  status: z.number(),
  contentType: z.string(),
  content: z.string(),
  truncated: z.boolean(),
});

export type WebFetchOutput = z.infer<typeof webFetchOutputSchema>;

export const webFetchToolOutputSchema = webFetchOutputSchema.extend({
  wrappedContent: z.string(),
});

export type WebFetchToolOutput = z.infer<typeof webFetchToolOutputSchema>;

export interface WebFetchOptions {
  allowPrivateNetwork?: boolean | undefined;
  allowedDomains?: string[] | undefined;
  deniedDomains?: string[] | undefined;
  maxFetchBytes?: number | undefined;
  timeoutMs?: number | undefined;
  fetchFn?: typeof fetch | undefined;
  lookupFn?: (hostname: string) => Promise<{ address: string; family: number }[]>;
}
