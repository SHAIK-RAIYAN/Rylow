import { z } from "zod";
import { type EffortLevel, effortLevelSchema } from "./settings.js";

export { type EffortLevel, effortLevelSchema };

export const ProtocolFamilySchema = z.enum([
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
  "google-genai",
  "bedrock-converse",
]);
export type ProtocolFamily = z.infer<typeof ProtocolFamilySchema>;

export const EffortMappingSchema = z.object({
  param: z.string(),
  levels: z.record(z.string(), z.string().nullable()),
  default: effortLevelSchema.nullable().optional(),
  canDisable: z.boolean(),
  crossModelReplay: z.boolean().default(false),
  native: z.array(z.string()).optional(),
  /**
   * Anthropic only. "adaptive": send thinking {type:"adaptive"} (models where thinking is off
   * until asked for). "budget": send thinking {type:"enabled", budget_tokens} sized from the
   * effort (models without adaptive thinking). Absent: send no thinking config.
   */
  thinking: z.enum(["adaptive", "budget"]).optional(),
});
export type EffortMapping = z.infer<typeof EffortMappingSchema>;

export const ModelCapsSchema = z.object({
  tools: z.boolean().default(true),
  parallelTools: z.boolean().default(false),
  toolChoice: z
    .union([z.array(z.enum(["auto", "none", "required", "named"])), z.boolean()])
    .optional()
    .default(["auto", "none"]),
  forcedToolChoice: z.boolean().default(true),
  vision: z.boolean().default(false),
  jsonSchema: z.boolean().default(false),
  promptCache: z.enum(["none", "implicit", "explicit"]).default("none"),
  samplingParams: z.boolean().default(true),
  prefill: z.boolean().default(false),
  reasoning: z.union([EffortMappingSchema, z.boolean()]).nullable().default(null),
  thinkingDisable: z.boolean().optional(),
  streaming: z.boolean().optional(),
});
export type ModelCaps = z.infer<typeof ModelCapsSchema>;

/**
 * Long-context price tier. When a request's input exceeds `aboveInputTokens`,
 * the whole request (all input, output and cached tokens) is billed at the tier
 * rates, as Anthropic, OpenAI, xAI and Alibaba document for their tiers.
 */
export const ModelPricingTierSchema = z.object({
  aboveInputTokens: z.number(),
  inputPerM: z.number(),
  outputPerM: z.number(),
  cachedInputPerM: z.number().optional(),
});
export type ModelPricingTier = z.infer<typeof ModelPricingTierSchema>;

export const ModelScheduledChangeSchema = z.object({
  effective: z.string(),
  inputPerM: z.number().optional(),
  outputPerM: z.number().optional(),
  note: z.string(),
});
export type ModelScheduledChange = z.infer<typeof ModelScheduledChangeSchema>;

export const ModelPricingSchema = z.object({
  currency: z.literal("USD"),
  inputPerM: z.number().nullable(),
  outputPerM: z.number().nullable(),
  cachedInputPerM: z.number().nullable().optional(),
  cacheWritePerM: z.number().nullable().optional(),
  tiers: z.array(ModelPricingTierSchema).optional(),
  scheduledChanges: z.array(ModelScheduledChangeSchema).optional(),
  asOf: z.string(),
  source: z.string(),
});
export type ModelPricing = z.infer<typeof ModelPricingSchema>;

export const ModelFreeTierSchema = z.object({
  available: z.boolean(),
  dataUsedForTraining: z.boolean().nullable(),
  limitsNote: z.string(),
  asOf: z.string(),
  source: z.string(),
});
export type ModelFreeTier = z.infer<typeof ModelFreeTierSchema>;

export const ModelLifecycleSchema = z.object({
  deprecated: z.boolean(),
  reroutesTo: z.string().optional(),
  effective: z.string().optional(),
});
export type ModelLifecycle = z.infer<typeof ModelLifecycleSchema>;

/**
 * verified: checked on the provider's official page (see sourceUrl, verifiedAt).
 * primary-unverified: not confirmed; kept out of model pickers.
 * discovered: listed by the provider's live models endpoint (`rylow model refresh`).
 */
export const ModelEvidenceSchema = z.enum([
  "verified",
  "primary-unverified",
  "background",
  "user",
  "discovered",
]);
export type ModelEvidence = z.infer<typeof ModelEvidenceSchema>;

export const ModelSourceSchema = z.enum(["seed", "remote", "live", "user"]);
export type ModelSource = z.infer<typeof ModelSourceSchema>;

export const ModelAvailabilitySchema = z
  .enum(["listed", "not-listed", "unknown"])
  .default("unknown");
export type ModelAvailability = z.infer<typeof ModelAvailabilitySchema>;

export const ModelInfoSchema = z.object({
  ref: z
    .string()
    .regex(/^[a-z0-9_-]+\/.+$/)
    .optional(),
  displayName: z.string().optional(),
  family: ProtocolFamilySchema.optional(),
  contextWindow: z.number().int().positive().nullable().optional(),
  maxOutput: z.number().int().positive().nullable().optional(),
  caps: ModelCapsSchema,
  pricing: ModelPricingSchema.nullable().optional(),
  freeTier: ModelFreeTierSchema.nullable().optional(),
  availability: ModelAvailabilitySchema.optional(),
  lifecycle: ModelLifecycleSchema.optional(),
  evidence: ModelEvidenceSchema.optional(),
  verifiedAt: z.string().optional(),
  source: ModelSourceSchema.optional(),
  /** Official page the entry was checked against (evidence "verified"). */
  sourceUrl: z.string().optional(),
  // Convenience fields for backwards compatibility with existing codebase
  id: z.string().optional(),
  name: z.string().optional(),
  provider: z.string().optional(),
  tier: z.enum(["free", "paid"]).optional(),
  cost: z.unknown().optional(),
});
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

export const SeedCatalogSchema = z.object({
  schemaVersion: z.number(),
  generatedAt: z.string(),
  models: z.array(ModelInfoSchema),
});
export type SeedCatalog = z.infer<typeof SeedCatalogSchema>;

/**
 * Normalizes a partial model info record with required defaults and id/provider splits.
 */
export function normalizeModelInfo(raw: Record<string, unknown>): ModelInfo {
  const rawRef = typeof raw.ref === "string" ? raw.ref : undefined;
  const rawProvider = typeof raw.provider === "string" ? raw.provider : undefined;
  const rawId = typeof raw.id === "string" ? raw.id : undefined;

  const ref =
    rawRef ?? (rawProvider && rawId ? `${rawProvider}/${rawId}` : (rawId ?? "unknown/model"));
  const parts = ref.split("/");
  const provider = rawProvider ?? parts[0] ?? "";
  const id = rawId ?? parts.slice(1).join("/") ?? ref;
  const displayName = typeof raw.displayName === "string" ? raw.displayName : undefined;
  const rawName = typeof raw.name === "string" ? raw.name : undefined;
  const name = displayName ?? rawName ?? id;

  const caps = (raw.caps as ModelCaps | undefined) ?? {
    tools: true,
    parallelTools: false,
    toolChoice: ["auto", "none"],
    forcedToolChoice: true,
    vision: false,
    jsonSchema: false,
    promptCache: "none",
    samplingParams: true,
    prefill: false,
    reasoning: null,
  };

  return {
    ref,
    id,
    name,
    provider,
    displayName: displayName ?? name,
    family: raw.family as ProtocolFamily | undefined,
    contextWindow: raw.contextWindow !== undefined ? (raw.contextWindow as number | null) : null,
    maxOutput: raw.maxOutput !== undefined ? (raw.maxOutput as number | null) : null,
    caps,
    pricing: (raw.pricing as ModelPricing | null | undefined) ?? null,
    freeTier: (raw.freeTier as ModelFreeTier | null | undefined) ?? null,
    availability: (raw.availability as ModelAvailability | undefined) ?? "unknown",
    lifecycle: raw.lifecycle as ModelLifecycle | undefined,
    evidence: (raw.evidence as ModelEvidence | undefined) ?? "user",
    verifiedAt: (raw.verifiedAt as string | undefined) ?? new Date().toISOString().slice(0, 10),
    source: (raw.source as ModelSource | undefined) ?? "user",
    ...(typeof raw.sourceUrl === "string" ? { sourceUrl: raw.sourceUrl } : {}),
    tier: raw.tier as "free" | "paid" | undefined,
    cost: raw.cost,
  };
}
