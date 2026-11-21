import { z } from "zod";

export const contextSectionKindSchema = z.enum([
  "system",
  "tools",
  "instructions",
  "skills-index",
  "ledger",
  "summary",
  "repo-map",
  "file",
  "retrieval",
  "recent-turns",
  "older-turns",
  "environment",
  "user",
]);
export type ContextSectionKind = z.infer<typeof contextSectionKindSchema>;

export const contextCacheTierSchema = z.enum(["prefix", "semi", "none"]);
export type ContextCacheTier = z.infer<typeof contextCacheTierSchema>;

export const contextTrustTierSchema = z.enum(["trusted", "project", "untrusted"]);
export type ContextTrustTier = z.infer<typeof contextTrustTierSchema>;

export const contextManifestSectionSchema = z.object({
  kind: contextSectionKindSchema,
  ref: z.string().optional(),
  tokens: z.number().int(),
  reason: z.string().optional(),
  trust: contextTrustTierSchema.default("project"),
  cache: contextCacheTierSchema,
  trimmed: z.boolean().default(false),
});
export type ContextManifestSection = z.infer<typeof contextManifestSectionSchema>;

export const contextManifestExcludedSchema = z.object({
  kind: z.string(),
  ref: z.string().optional(),
  tokens: z.number().int(),
  why: z.enum(["budget", "policy", "secret", "stale"]),
});
export type ContextManifestExcluded = z.infer<typeof contextManifestExcludedSchema>;

export const contextManifestDataSchema = z.object({
  effectiveTokens: z.number(),
  maxBudget: z.number(),
  slices: z.array(
    z.object({
      name: z.string(),
      tokens: z.number(),
      cacheable: z.boolean(),
    }),
  ),
  requestId: z.string().optional(),
  model: z.string().optional(),
  window: z.number().int().optional(),
  reservedOutput: z.number().int().optional(),
  estimatedInput: z.number().int().optional(),
  calibration: z.number().optional(),
  sections: z.array(contextManifestSectionSchema).optional(),
  excluded: z.array(contextManifestExcludedSchema).optional(),
  cacheInvalidated: z.string().optional(),
});
export type ContextManifestData = z.infer<typeof contextManifestDataSchema>;
