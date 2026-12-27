import type { EffortMapping, ModelInfo } from "@rylow/protocol";

export interface EffortInfo {
  supported: boolean;
  param?: string | undefined;
  defaultLevel: string | null;
  supportedLevels: string[];
  nativeExtras: string[];
  mappings: Record<string, string>;
  canDisable: boolean;
}

/**
 * Extracts and inspects effort mapping configuration for a given model.
 * Level hiding rule (MODEL_CATALOG.md §3): A level with no documented native equivalent is hidden.
 */
export function getModelEffortInfo(model: ModelInfo | undefined): EffortInfo {
  if (!model?.caps?.reasoning || typeof model.caps.reasoning !== "object") {
    return {
      supported: false,
      defaultLevel: null,
      supportedLevels: [],
      nativeExtras: [],
      mappings: {},
      canDisable: false,
    };
  }

  const reasoning = model.caps.reasoning as EffortMapping;
  const supportedLevels: string[] = [];
  const mappings: Record<string, string> = {};

  const canonicalOrder = ["minimal", "low", "medium", "high", "max"];
  for (const level of canonicalOrder) {
    const nativeVal = reasoning.levels[level];
    if (nativeVal !== null && nativeVal !== undefined) {
      supportedLevels.push(level);
      mappings[level] = nativeVal;
    }
  }

  // Find native extras (e.g. "xhigh")
  const nativeExtras: string[] = [];
  if (reasoning.native) {
    for (const nat of reasoning.native) {
      if (!supportedLevels.includes(nat) && !Object.values(mappings).includes(nat)) {
        nativeExtras.push(nat);
      }
    }
  }

  return {
    supported: supportedLevels.length > 0 || nativeExtras.length > 0,
    param: reasoning.param,
    defaultLevel: reasoning.default ?? null,
    supportedLevels,
    nativeExtras,
    mappings,
    canDisable: Boolean(reasoning.canDisable),
  };
}

/**
 * Validates whether an effort level is supported by the model (including native extras like xhigh).
 */
export function validateEffortLevel(
  model: ModelInfo | undefined,
  level: string,
): {
  valid: boolean;
  mappedNative?: string | undefined;
  isOverride?: boolean | undefined;
  error?: string | undefined;
} {
  const info = getModelEffortInfo(model);
  if (!info.supported) {
    return {
      valid: false,
      error: `Reasoning effort is not supported by model '${model?.ref ?? "unknown"}'`,
    };
  }

  const lower = level.toLowerCase();
  if (info.supportedLevels.includes(lower)) {
    return {
      valid: true,
      mappedNative: info.mappings[lower],
      isOverride: false,
    };
  }

  if (info.nativeExtras.includes(lower)) {
    return {
      valid: true,
      mappedNative: lower,
      isOverride: true,
    };
  }

  const allSupported = [...info.supportedLevels, ...info.nativeExtras].join(", ");
  return {
    valid: false,
    error: `Effort level '${level}' is not supported by '${model?.ref ?? "model"}'. Available: ${allSupported}`,
  };
}

/**
 * Wire value to send for an effort level, taken from the catalog mapping
 * (`caps.reasoning.levels`). Undefined when the model has no mapping, the
 * level has no documented native equivalent, or the level is unset: callers
 * then send nothing and the provider's default applies. `forbidden` lists
 * native values a given wire format never accepts (e.g. "minimal").
 */
export function catalogEffortValue(
  reasoning: unknown,
  level: string | undefined,
  forbidden: readonly string[] = [],
): string | undefined {
  if (!level || !reasoning || typeof reasoning !== "object") return undefined;
  const levels = (reasoning as { levels?: unknown }).levels;
  if (!levels || typeof levels !== "object") return undefined;
  const native = (levels as Record<string, unknown>)[level];
  if (typeof native !== "string" || native.length === 0) {
    // A native-only level ("xhigh") is sent as is when the mapping lists it.
    const extras = (reasoning as { native?: unknown }).native;
    if (native === undefined && Array.isArray(extras) && extras.includes(level)) {
      return forbidden.includes(level) ? undefined : level;
    }
    return undefined;
  }
  return forbidden.includes(native) ? undefined : native;
}
