import * as dns from "node:dns/promises";
import * as http from "node:http";
import * as net from "node:net";
import type { Duplex } from "node:stream";
import { isPrivateOrReservedIP } from "./net-safety.js";
import { DEFAULT_ALLOW_DOMAINS } from "./types.js";

/**
 * Local filtering proxy for `sandbox.network = "allowlist"`. The OS sandbox only lets a
 * command reach this loopback port; every CONNECT or plain-HTTP request is checked here:
 *  - the host must be on the allowlist (exact name or a subdomain of an entry),
 *  - DNS is resolved by the proxy itself and every address must be public (no private,
 *    loopback, link-local or metadata ranges),
 *  - the upstream connection is made to the resolved IP, so a second, different DNS answer
 *    (rebinding) cannot redirect it.
 */

export type LookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface EgressProxyOptions {
  allowHosts?: readonly string[] | undefined;
  denyHosts?: readonly string[] | undefined;
  /** Test seam; defaults to dns.lookup({ all: true }). */
  lookup?: LookupFn | undefined;
  /** Test seam: skip the private-address check (loopback test servers). */
  allowPrivateAddresses?: boolean | undefined;
  /** Called for every refused request (audit log). */
  onDeny?: ((host: string, reason: string) => void) | undefined;
}

export interface EgressProxy {
  port: number;
  url: string;
  close(): Promise<void>;
}

const defaultLookup: LookupFn = (hostname) => dns.lookup(hostname, { all: true });

export function hostMatches(host: string, entries: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return entries.some((e) => {
    const a = e.toLowerCase().replace(/^\*\./, "");
    return h === a || h.endsWith(`.${a}`);
  });
}

type Verdict = { ok: true; address: string } | { ok: false; reason: string };

async function resolveAllowed(host: string, opts: EgressProxyOptions): Promise<Verdict> {
  const allow = opts.allowHosts ?? DEFAULT_ALLOW_DOMAINS;
  if (opts.denyHosts && hostMatches(host, opts.denyHosts)) {
    return { ok: false, reason: "host is denied" };
  }
  if (!hostMatches(host, allow)) return { ok: false, reason: "host is not on the allowlist" };
  const literal = net.isIP(host) ? host : undefined;
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = literal
      ? [{ address: literal, family: net.isIP(literal) }]
      : await (opts.lookup ?? defaultLookup)(host);
  } catch {
    return { ok: false, reason: "host did not resolve" };
  }
  if (addresses.length === 0) return { ok: false, reason: "host did not resolve" };
  if (!opts.allowPrivateAddresses) {
    // One private answer poisons the set: a rebinding host mixes public and private records.
    if (addresses.some((a) => isPrivateOrReservedIP(a.address))) {
      return { ok: false, reason: "host resolves to a private or reserved address" };
    }
  }
  return { ok: true, address: (addresses[0] as { address: string }).address };
}

function splitHostPort(target: string, defaultPort: number): { host: string; port: number } | null {
  const m = /^\[([^\]]+)\](?::(\d+))?$/.exec(target) ?? /^([^:]+)(?::(\d+))?$/.exec(target);
  if (!m?.[1]) return null;
  const port = m[2] ? Number.parseInt(m[2], 10) : defaultPort;
  if (!(port > 0 && port < 65536)) return null;
  return { host: m[1], port };
}

function refuse(socket: Duplex, reason: string): void {
  socket.end(
    `HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nBlocked by sandbox.network allowlist: ${reason}\n`,
  );
}

/** Starts the proxy on 127.0.0.1 with an ephemeral port. */
export async function startEgressProxy(options: EgressProxyOptions = {}): Promise<EgressProxy> {
  const sockets = new Set<net.Socket>();
  const track = (s: net.Socket): void => {
    sockets.add(s);
    s.once("close", () => sockets.delete(s));
  };

  const server = http.createServer(async (req, res) => {
    // Plain HTTP proxying: the request line carries an absolute URL.
    let url: URL;
    try {
      url = new URL(req.url ?? "");
    } catch {
      res.writeHead(400).end("Bad proxy request\n");
      return;
    }
    if (url.protocol !== "http:") {
      res.writeHead(403).end("Only http: or CONNECT is proxied\n");
      return;
    }
    const verdict = await resolveAllowed(url.hostname.replace(/^\[|\]$/g, ""), options);
    if (!verdict.ok) {
      options.onDeny?.(url.hostname, verdict.reason);
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end(`Blocked by sandbox.network allowlist: ${verdict.reason}\n`);
      return;
    }
    const headers = { ...req.headers };
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];
    const upstream = http.request(
      {
        host: verdict.address,
        port: url.port ? Number(url.port) : 80,
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers: { ...headers, host: url.host },
      },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    // Client gone (or done): do not leave the upstream request hanging.
    res.once("close", () => upstream.destroy());
    req.pipe(upstream);
  });

  server.on("connection", track);

  server.on("connect", async (req, clientSocket: Duplex, head: Buffer) => {
    // Before the async lookup: an early client reset must not be an unhandled 'error'.
    clientSocket.on("error", () => clientSocket.destroy());
    const target = splitHostPort(req.url ?? "", 443);
    if (!target) {
      refuse(clientSocket, "bad target");
      return;
    }
    const verdict = await resolveAllowed(target.host, options);
    if (!verdict.ok) {
      options.onDeny?.(target.host, verdict.reason);
      refuse(clientSocket, verdict.reason);
      return;
    }
    const upstream = net.connect({ host: verdict.address, port: target.port }, () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    track(upstream);
    upstream.on("error", () => clientSocket.destroy());
    // pipe() does not propagate close: tear both halves down together.
    upstream.once("close", () => clientSocket.destroy());
    clientSocket.once("close", () => upstream.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  // The shared proxy must not keep the CLI alive at exit; live connections still do.
  server.unref();
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

// ---- shared on-demand instance used by runProcess

let configuredHosts: string[] | undefined;
let sharedProxy: Promise<EgressProxy> | undefined;
let denyListener: ((host: string, reason: string) => void) | undefined;

/** Sets `sandbox.allowedHosts` (added to the package-registry defaults) and the deny hook. */
export function configureSandboxEgress(options: {
  allowedHosts?: readonly string[] | undefined;
  onDeny?: ((host: string, reason: string) => void) | undefined;
}): void {
  const next = [...(options.allowedHosts ?? [])];
  if (JSON.stringify(next) !== JSON.stringify(configuredHosts ?? [])) {
    configuredHosts = next;
    // New allowlist: the next command starts a fresh proxy.
    void closeSharedEgressProxy();
  }
  denyListener = options.onDeny;
}

/** The shared proxy, started on first use. */
export function getSharedEgressProxy(): Promise<EgressProxy> {
  sharedProxy ??= startEgressProxy({
    allowHosts: [...DEFAULT_ALLOW_DOMAINS, ...(configuredHosts ?? [])],
    onDeny: (h, r) => denyListener?.(h, r),
  });
  return sharedProxy;
}

export async function closeSharedEgressProxy(): Promise<void> {
  const p = sharedProxy;
  sharedProxy = undefined;
  if (p) await p.then((x) => x.close()).catch(() => {});
}

/** HTTP(S)_PROXY environment that points a command at the proxy. */
export function proxyEnvironment(proxy: EgressProxy): Record<string, string> {
  return {
    HTTP_PROXY: proxy.url,
    HTTPS_PROXY: proxy.url,
    ALL_PROXY: proxy.url,
    http_proxy: proxy.url,
    https_proxy: proxy.url,
    all_proxy: proxy.url,
    NO_PROXY: "",
    no_proxy: "",
  };
}
