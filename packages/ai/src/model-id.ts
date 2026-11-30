/**
 * Strips provider prefix from a model ID (e.g. "deepseek/deepseek-reasoner" -> "deepseek-reasoner",
 * "openrouter/anthropic/claude-sonnet-4.5" -> "anthropic/claude-sonnet-4.5").
 */
export function cleanModelId(modelId: string, providerId?: string): string {
  if (providerId && modelId.startsWith(`${providerId}/`)) {
    return modelId.slice(providerId.length + 1);
  }
  const i = modelId.indexOf("/");
  return i >= 0 ? modelId.slice(i + 1) : modelId;
}
