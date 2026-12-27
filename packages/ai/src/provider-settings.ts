import type { Settings } from "@rylow/protocol";
import { createCustomProvider } from "./providers/custom.js";
import type { ProviderDef } from "./providers/ollama.js";
import { ProviderRegistry } from "./registry.js";

export type HostClass = "loopback" | "private" | "public";

/**
 * Classifies a URL's host. Only localhost, 127.0.0.0/8 and ::1 are loopback.
 * RFC 1918 ranges (10/8, 172.16/12, 192.168/16), link-local 169.254/16,
 * IPv6 ULA fc00::/7 and link-local fe80::/10 are private LAN; anything else
 * is public.
 */
export function classifyHost(url: string): HostClass {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "public";
  }
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1") return "loopback";
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127) return "loopback";
    if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) return "private";
    if (a === 169 && b === 254) return "private";
    return "public";
  }
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return "private";
  return "public";
}

/**
 * Checks a provider base URL for transport security. https is always fine;
 * plain http is fine on loopback, allowed with a warning on a private LAN, and
 * refused for a public host unless `allowInsecure` is set.
 */
export function checkBaseUrl(
  url: string,
  allowInsecure = false,
): { ok: boolean; warning?: string | undefined; error?: string | undefined } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, error: `Invalid URL '${url}'.` };
  }
  if (parsed.protocol === "https:") return { ok: true };
  if (parsed.protocol !== "http:") {
    return { ok: false, error: `Unsupported URL scheme '${parsed.protocol}' in '${url}'.` };
  }
  const cls = classifyHost(url);
  if (cls === "loopback") return { ok: true };
  if (cls === "private") {
    return {
      ok: true,
      warning: `'${url}' uses plain HTTP on your local network: API keys and prompts are not encrypted in transit.`,
    };
  }
  if (allowInsecure) {
    return {
      ok: true,
      warning: `'${url}' uses plain HTTP to a public host (allowInsecure is set): traffic is not encrypted.`,
    };
  }
  return {
    ok: false,
    error: `Non-TLS remote host refused for '${url}'. Use https:// or a loopback/LAN address.`,
  };
}

/** Built-in provider definitions, as shipped (for reverting overrides). */
let builtins: Map<string, ProviderDef> | undefined;
export function builtinProviderDefs(): Map<string, ProviderDef> {
  builtins ??= new Map(new ProviderRegistry().list().map((d) => [d.id, d]));
  return builtins;
}

/**
 * Applies `settings.providers` to a registry: a built-in id gets its baseUrl,
 * defaultModel, headers and numCtx overridden; any other id is registered as a
 * custom provider (needs baseUrl). Insecure base URLs are skipped. Returns
 * warnings to show the user.
 */
export function applyProviderSettings(
  registry: ProviderRegistry,
  settings: Pick<Settings, "providers">,
): string[] {
  const warnings: string[] = [];
  const shipped = builtinProviderDefs();
  for (const [id, cfg] of Object.entries(settings.providers ?? {})) {
    if (cfg.baseUrl) {
      const check = checkBaseUrl(cfg.baseUrl, cfg.allowInsecure);
      if (!check.ok) {
        warnings.push(`providers.${id}: ${check.error} Provider setting ignored.`);
        continue;
      }
      if (check.warning) warnings.push(`providers.${id}: ${check.warning}`);
    }

    const base = shipped.get(id);
    if (base) {
      registry.register({
        ...base,
        ...(cfg.name ? { name: cfg.name } : {}),
        ...(cfg.baseUrl ? { baseUrl: cfg.baseUrl } : {}),
        ...(cfg.defaultModel ? { defaultModel: cfg.defaultModel } : {}),
        ...(cfg.apiKeyEnv ? { apiKeyEnv: cfg.apiKeyEnv } : {}),
        ...(cfg.headers ? { headers: { ...base.headers, ...cfg.headers } } : {}),
        ...(cfg.numCtx ? { numCtx: cfg.numCtx } : {}),
      });
      continue;
    }

    if (!cfg.baseUrl) {
      warnings.push(
        `providers.${id}: a custom provider needs a baseUrl. Provider setting ignored.`,
      );
      continue;
    }
    registry.register(
      createCustomProvider({
        id,
        baseUrl: cfg.baseUrl,
        authType: cfg.authType ?? (cfg.apiKeyEnv ? "bearer" : "none"),
        ...(cfg.name ? { name: cfg.name } : {}),
        ...(cfg.family ? { family: cfg.family } : {}),
        ...(cfg.authHeader ? { authHeader: cfg.authHeader } : {}),
        ...(cfg.apiKeyEnv ? { apiKeyEnv: cfg.apiKeyEnv } : {}),
        ...(cfg.defaultModel ? { defaultModel: cfg.defaultModel } : {}),
        ...(cfg.headers ? { headers: cfg.headers } : {}),
        ...(cfg.numCtx ? { numCtx: cfg.numCtx } : {}),
      }),
    );
  }
  return warnings;
}
