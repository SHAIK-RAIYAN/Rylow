import * as dns from "node:dns/promises";
import * as net from "node:net";

/**
 * Checks whether an IPv4 or IPv6 address belongs to private, loopback,
 * link-local, or reserved ranges (SSRF guard).
 * Normative reference: docs/blueprint/integrations/GITHUB_VERCEL_WEB.md §4
 */
export function isPrivateOrReservedIP(ip: string): boolean {
  // Check IPv4-mapped IPv6 (e.g., ::ffff:127.0.0.1 or ::ffff:169.254.169.254)
  if (ip.toLowerCase().startsWith("::ffff:")) {
    const v4part = ip.slice(7);
    if (net.isIPv4(v4part)) {
      return isPrivateOrReservedIP(v4part);
    }
  }

  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split(".").map((p) => Number.parseInt(p, 10));
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) {
      return true; // Malformed IPv4 -> treat as unsafe
    }

    const [b0, b1] = parts;
    if (b0 === undefined || b1 === undefined) return true;

    // 0.0.0.0/8 (Current network)
    if (b0 === 0) return true;

    // 10.0.0.0/8 (Private)
    if (b0 === 10) return true;

    // 100.64.0.0/10 (Carrier-grade NAT)
    if (b0 === 100 && b1 >= 64 && b1 <= 127) return true;

    // 127.0.0.0/8 (Loopback)
    if (b0 === 127) return true;

    // 169.254.0.0/16 (Link-local, AWS/GCP/Azure instance metadata)
    if (b0 === 169 && b1 === 254) return true;

    // 172.16.0.0/12 (Private 172.16.0.0 - 172.31.255.255)
    if (b0 === 172 && b1 >= 16 && b1 <= 31) return true;

    // 192.0.0.0/24 (IETF Protocol Assignments)
    if (b0 === 192 && b1 === 0 && parts[2] === 0) return true;

    // 192.168.0.0/16 (Private)
    if (b0 === 192 && b1 === 168) return true;

    // 198.18.0.0/15 (Benchmarking)
    if (b0 === 198 && (b1 === 18 || b1 === 19)) return true;

    // 224.0.0.0/4 (Multicast)
    if (b0 >= 224 && b0 <= 239) return true;

    // 240.0.0.0/4 (Reserved)
    if (b0 >= 240) return true;

    return false;
  }

  if (family === 6) {
    const lower = ip.toLowerCase();

    // :: (Unspecified)
    if (lower === "::") return true;

    // ::1 (Loopback)
    if (lower === "::1" || lower === "0:0:0:0:0:0:0:1") return true;

    // fc00::/7 (Unique local address / private)
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true;

    // fe80::/10 (Link-local)
    if (
      lower.startsWith("fe8") ||
      lower.startsWith("fe9") ||
      lower.startsWith("fea") ||
      lower.startsWith("feb")
    ) {
      return true;
    }

    // ff00::/8 (Multicast)
    if (lower.startsWith("ff")) return true;

    return false;
  }

  return false;
}

export interface SsrfCheckResult {
  safe: boolean;
  reason?: string | undefined;
}

/**
 * Validates a URL against SSRF and domain restrictions.
 */
export async function checkUrlSafety(
  targetUrl: URL,
  options: {
    allowPrivateNetwork?: boolean | undefined;
    allowedDomains?: string[] | undefined;
    deniedDomains?: string[] | undefined;
    lookupFn?: ((hostname: string) => Promise<{ address: string; family: number }[]>) | undefined;
  } = {},
): Promise<SsrfCheckResult> {
  // 1. Protocol check: only http and https are permitted
  if (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:") {
    return {
      safe: false,
      reason: `POLICY_SSRF_BLOCKED: Protocol '${targetUrl.protocol}' is forbidden; only http: and https: are allowed.`,
    };
  }

  const hostname = targetUrl.hostname.toLowerCase();

  // 2. Denied domains check
  if (options.deniedDomains && options.deniedDomains.length > 0) {
    for (const denied of options.deniedDomains) {
      const d = denied.toLowerCase();
      if (hostname === d || hostname.endsWith(`.${d}`)) {
        return {
          safe: false,
          reason: `POLICY_DOMAIN_DENIED: Domain '${hostname}' is in web.deniedDomains.`,
        };
      }
    }
  }

  // 3. Allowed domains check (if whitelist is configured)
  if (options.allowedDomains && options.allowedDomains.length > 0) {
    let allowed = false;
    for (const allow of options.allowedDomains) {
      const a = allow.toLowerCase();
      if (hostname === a || hostname.endsWith(`.${a}`)) {
        allowed = true;
        break;
      }
    }
    if (!allowed) {
      return {
        safe: false,
        reason: `POLICY_DOMAIN_NOT_ALLOWED: Domain '${hostname}' is not in web.allowedDomains.`,
      };
    }
  }

  // If private network is explicitly permitted by user, skip IP checks
  if (options.allowPrivateNetwork) {
    return { safe: true };
  }

  // 4. Direct IP address check in hostname
  const cleanHost = hostname.replace(/^\[/, "").replace(/\]$/, "");
  if (net.isIP(cleanHost)) {
    if (isPrivateOrReservedIP(cleanHost)) {
      return {
        safe: false,
        reason: `POLICY_SSRF_BLOCKED: Direct private or reserved IP address '${cleanHost}' is forbidden.`,
      };
    }
    return { safe: true };
  }

  // 5. Hostname check for obvious loopback/local aliases
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    return {
      safe: false,
      reason: `POLICY_SSRF_BLOCKED: Local domain name '${hostname}' resolves to private network.`,
    };
  }

  // 6. DNS resolution check (re-check IP after resolution to prevent DNS rebinding)
  try {
    const lookup =
      options.lookupFn ??
      (async (host: string) => {
        const res = await dns.lookup(host, { all: true });
        return res;
      });

    const addresses = await lookup(hostname);
    for (const addr of addresses) {
      if (isPrivateOrReservedIP(addr.address)) {
        return {
          safe: false,
          reason: `POLICY_SSRF_BLOCKED: Domain '${hostname}' resolved to private address '${addr.address}'.`,
        };
      }
    }
  } catch (err: unknown) {
    return {
      safe: false,
      reason: `DNS_RESOLUTION_FAILED: Failed to resolve '${hostname}': ${(err as Error).message}`,
    };
  }

  return { safe: true };
}
