import * as dns from "node:dns/promises";
import * as net from "node:net";

/**
 * Parses an IPv6 address (with `::` compression, an optional dotted IPv4 tail and an
 * optional zone id) into 8 hextets. Returns null when malformed.
 */
export function parseIPv6(input: string): number[] | null {
  let ip = input.toLowerCase();
  const zone = ip.indexOf("%");
  if (zone >= 0) ip = ip.slice(0, zone);
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);

  // Dotted IPv4 tail (::ffff:1.2.3.4) -> two hextets
  const lastColon = ip.lastIndexOf(":");
  const tail = ip.slice(lastColon + 1);
  if (tail.includes(".")) {
    if (!net.isIPv4(tail)) return null;
    const o = tail.split(".").map((p) => Number.parseInt(p, 10));
    ip = `${ip.slice(0, lastColon + 1)}${(((o[0] ?? 0) << 8) | (o[1] ?? 0)).toString(16)}:${(((o[2] ?? 0) << 8) | (o[3] ?? 0)).toString(16)}`;
  }

  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const h of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(h)) return null;
      out.push(Number.parseInt(h, 16));
    }
    return out;
  };
  const head = parse(halves[0] ?? "");
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const rest = parse(halves[1] ?? "");
  if (!rest) return null;
  const missing = 8 - head.length - rest.length;
  if (missing < 1) return null; // "::" must stand for at least one group
  return [...head, ...new Array<number>(missing).fill(0), ...rest];
}

function v4From(hi: number, lo: number): string {
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
}

function isPrivateIPv6(ip: string): boolean {
  const h = parseIPv6(ip);
  if (h === null || h.length !== 8) return true; // malformed -> unsafe
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  // IPv4-compatible (::a.b.c.d, covers :: and ::1) and IPv4-mapped (::ffff:a.b.c.d):
  // convert the last 32 bits and re-check as IPv4.
  const firstFiveZero = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0;
  if (firstFiveZero && (h5 === 0 || h5 === 0xffff)) {
    return isPrivateOrReservedIP(v4From(h6, h7));
  }
  // NAT64 64:ff9b::/96 embeds an IPv4 address; 64:ff9b:1::/48 is local-use (blocked).
  if (h0 === 0x64 && h1 === 0xff9b) {
    if (h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return isPrivateOrReservedIP(v4From(h6, h7));
    return true;
  }
  // 6to4 2002::/16 embeds an IPv4 address in hextets 1-2.
  if (h0 === 0x2002) return isPrivateOrReservedIP(v4From(h1, h2));
  // Teredo 2001::/32 and documentation 2001:db8::/32
  if (h0 === 0x2001 && (h1 === 0 || h1 === 0x0db8)) return true;
  // 100::/64 discard-only
  if (h0 === 0x100 && h1 === 0 && h2 === 0 && h3 === 0) return true;
  // fc00::/7 unique local, fe80::/10 link-local, fec0::/10 site-local, ff00::/8 multicast
  if ((h0 & 0xfe00) === 0xfc00) return true;
  if ((h0 & 0xffc0) === 0xfe80 || (h0 & 0xffc0) === 0xfec0) return true;
  if ((h0 & 0xff00) === 0xff00) return true;
  return false;
}

/**
 * Checks whether an IPv4 or IPv6 address belongs to private, loopback,
 * link-local, or reserved ranges (SSRF guard).
 * Normative reference: docs/blueprint/integrations/GITHUB_VERCEL_WEB.md §4
 */
export function isPrivateOrReservedIP(ip: string): boolean {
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
    return isPrivateIPv6(ip);
  }

  // Not an IP literal at all: fail closed.
  return true;
}

export interface SsrfCheckResult {
  safe: boolean;
  reason?: string | undefined;
}

/** Lower case, one trailing dot removed, so "evil.com." matches "evil.com". URL parsing already applies punycode. */
function normalizeHost(host: string): string {
  const lower = host.trim().toLowerCase();
  const bare = lower.endsWith(".") ? lower.slice(0, -1) : lower;
  try {
    return new URL(`http://${bare}`).hostname || bare;
  } catch {
    return bare;
  }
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

  const hostname = normalizeHost(targetUrl.hostname);

  // 2. Denied domains check
  if (options.deniedDomains && options.deniedDomains.length > 0) {
    for (const denied of options.deniedDomains) {
      const d = normalizeHost(denied);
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
      const a = normalizeHost(allow);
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
