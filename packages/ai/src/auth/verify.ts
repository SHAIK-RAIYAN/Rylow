import { rylowUserAgent } from "@rylow/protocol";
import type { ProviderDef } from "../providers/ollama.js";

export type KeyVerification =
  | { ok: true; status: number }
  | { ok: false; rejected: true; status: number; message: string }
  | { ok: false; rejected: false; message: string };

/**
 * Checks an API key against the provider's models endpoint (free, no tokens):
 * GET {baseUrl}/models with the provider's auth header (Anthropic also needs
 * anthropic-version). 401/403 means the key was rejected; other failures are
 * inconclusive (network, provider outage) and reported as such.
 */
export async function verifyApiKey(
  def: ProviderDef,
  apiKey: string,
  fetchFn: typeof fetch = globalThis.fetch,
  timeoutMs = 10000,
): Promise<KeyVerification> {
  const headers: Record<string, string> = { "User-Agent": rylowUserAgent(), ...def.headers };
  if (def.authType === "header" && def.authHeader) headers[def.authHeader] = apiKey;
  else headers.Authorization = `Bearer ${apiKey}`;
  if (def.family === "anthropic-messages") headers["anthropic-version"] = "2023-06-01";

  // OpenRouter serves /models to anyone: /key is the endpoint that checks the key.
  const path = def.id === "openrouter" ? "/key" : "/models";
  const url = `${def.baseUrl.replace(/\/+$/, "")}${path}`;
  try {
    const res = await fetchFn(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) return { ok: true, status: res.status };
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        rejected: true,
        status: res.status,
        message: `key rejected by ${def.name} (HTTP ${res.status})`,
      };
    }
    return {
      ok: false,
      rejected: false,
      message: `could not verify the key: ${url} returned HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      rejected: false,
      message: `could not verify the key: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Closest id by edit distance (for "did you mean" on typos); undefined if none is close. */
export function closestId(input: string, ids: readonly string[]): string | undefined {
  const dist = (a: string, b: string): number => {
    const row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      let prev = row[0] ?? 0;
      row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const tmp = row[j] ?? 0;
        row[j] = Math.min(
          (row[j] ?? 0) + 1,
          (row[j - 1] ?? 0) + 1,
          prev + (a[i - 1] === b[j - 1] ? 0 : 1),
        );
        prev = tmp;
      }
    }
    return row[b.length] ?? Number.POSITIVE_INFINITY;
  };
  let best: { id: string; d: number } | undefined;
  for (const id of ids) {
    const d = dist(input.toLowerCase(), id);
    if (!best || d < best.d) best = { id, d };
  }
  return best && best.d <= Math.max(2, Math.floor(input.length / 3)) ? best.id : undefined;
}

/**
 * Checks whether a keyless (local) server answers: Ollama on /api/tags, every
 * other server on {baseUrl}/models. Any HTTP answer below 500 means it is
 * running; a refused connection or timeout means it is not.
 */
export async function probeLocalServer(
  def: ProviderDef,
  fetchFn: typeof fetch = globalThis.fetch,
  timeoutMs = 1000,
): Promise<{ running: boolean; detail?: string }> {
  const base = def.baseUrl.replace(/\/+$/, "");
  const url = def.id === "ollama" ? `${base.replace(/\/v1$/, "")}/api/tags` : `${base}/models`;
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.status < 500 ? { running: true } : { running: false, detail: `HTTP ${res.status}` };
  } catch (err) {
    return { running: false, detail: err instanceof Error ? err.message : String(err) };
  }
}
