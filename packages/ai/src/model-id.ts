/**
 * Strips the provider prefix from a model reference, keeping any further
 * slashes that are part of the provider-native id
 * (e.g. "openrouter/anthropic/claude-sonnet-4.5" -> "anthropic/claude-sonnet-4.5").
 * When `providerId` is given and matches the prefix it is stripped exactly;
 * otherwise the first path segment is treated as the prefix.
 */
export function cleanModelId(modelId: string, providerId?: string): string {
  if (providerId && modelId.startsWith(`${providerId}/`)) {
    return modelId.slice(providerId.length + 1);
  }
  const i = modelId.indexOf("/");
  return i >= 0 ? modelId.slice(i + 1) : modelId;
}

/**
 * True when two model ids name the same model, ignoring a provider prefix on
 * either side ("deepseek/deepseek-reasoner" matches "deepseek-reasoner").
 * Used to decide whether stored reasoning may be replayed to the current model;
 * sessions saved before P06-T04 recorded the prefixed id.
 * When both providers are known they must match too: the same model name on another
 * provider (OpenAI vs an OpenRouter route) holds reasoning the other cannot read.
 */
export function sameModelId(
  a: string,
  b: string,
  providerA?: string | undefined,
  providerB?: string | undefined,
): boolean {
  if (providerA && providerB && providerA !== providerB) return false;
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}
