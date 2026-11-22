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
