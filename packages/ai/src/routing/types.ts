import { z } from "zod";
import type { ModelCatalog } from "../catalog/catalog.js";
import type { ModelRole } from "../types.js";

export type { ModelRole };

export const modelRoleSchema = z.enum([
  "main",
  "plan",
  "subagent",
  "review",
  "summarize",
  "title",
  "verifier",
  "compact",
  "router",
]);

export const routingModeSchema = z.enum(["off", "suggest", "auto"]);
export type RoutingMode = z.infer<typeof routingModeSchema>;

export const routingTaskComplexitySchema = z.enum(["trivial", "standard", "complex", "reasoning"]);
export type RoutingTaskComplexity = z.infer<typeof routingTaskComplexitySchema>;

export interface RoutingRecommendation {
  currentModel: string;
  suggestedModel: string;
  reason: string;
  complexity: RoutingTaskComplexity;
  estimatedCostRatio?: number | undefined;
  action: "keep" | "switch";
}

export interface RoutingEvaluationContext {
  prompt: string;
  currentModel: string;
  role?: ModelRole | undefined;
  mode?: RoutingMode | undefined;
  contextTokens?: number | undefined;
  availableModels?: string[] | undefined;
  /** Source of prices; without it only model-name tiers can tell cheap from dear. */
  catalog?: ModelCatalog | undefined;
}

export type FallbackReasonType =
  | "rate_limit"
  | "overloaded"
  | "quota_exceeded"
  | "auth_failed"
  | "network_error"
  | "service_error";

export interface FallbackResult {
  fromModel: string;
  toModel: string;
  fromProvider: string;
  toProvider: string;
  reason: string;
}
