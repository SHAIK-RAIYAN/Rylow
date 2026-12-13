import * as dns from "node:dns/promises";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import { Readable } from "node:stream";
import { isPrivateOrReservedIP } from "./ssrf.js";

export type ResolveFn = (hostname: string) => Promise<{ address: string; family: number }[]>;

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | { address: string; family: number }[],
  family?: number,
) => void;

export interface PinnedLookupOptions {
  allowPrivateNetwork?: boolean | undefined;
  resolve?: ResolveFn | undefined;
}

/**
 * Builds a `lookup` function for node:http(s) that resolves a name, rejects the connection if
 * ANY answer is private or reserved, and hands back only vetted addresses. Because the socket
 * connects to the address returned here, there is no gap between the check and the connect
 * for a DNS-rebinding answer to change in.
 */
export function createPinnedLookup(
  options: PinnedLookupOptions = {},
): (hostname: string, opts: { all?: boolean } | number | undefined, cb: LookupCallback) => void {
  const resolve: ResolveFn =
    options.resolve ?? ((host: string) => dns.lookup(host, { all: true, verbatim: true }));
  return (hostname, opts, cb) => {
    const all = typeof opts === "object" && opts !== null && opts.all === true;
    const answer = async (): Promise<{ address: string; family: number }[]> => {
      if (net.isIP(hostname)) {
        return [{ address: hostname, family: net.isIP(hostname) }];
      }
      return resolve(hostname);
    };
    answer().then(
      (addrs) => {
        if (addrs.length === 0) {
          cb(
            Object.assign(new Error(`DNS_RESOLUTION_FAILED: no address for '${hostname}'`), {
              code: "ENOTFOUND",
            }),
            "",
          );
          return;
        }
        if (!options.allowPrivateNetwork) {
          const bad = addrs.find((a) => isPrivateOrReservedIP(a.address));
          if (bad) {
            cb(
              Object.assign(
                new Error(
                  `POLICY_SSRF_BLOCKED: '${hostname}' resolved to private address '${bad.address}' at connect time.`,
                ),
                { code: "ESSRF" },
              ),
              "",
            );
            return;
          }
        }
        if (all) cb(null, addrs);
        else cb(null, addrs[0]?.address ?? "", addrs[0]?.family);
      },
      (err: Error) => cb(err as NodeJS.ErrnoException, ""),
    );
  };
}

export interface PinnedFetchOptions extends PinnedLookupOptions {}

const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);

/**
 * A `fetch`-shaped GET client (redirect: "manual" semantics) whose connections are pinned to
 * the address vetted by {@link createPinnedLookup}. Used as the default fetch for web_fetch.
 */
export function createPinnedFetch(options: PinnedFetchOptions = {}): typeof fetch {
  const lookup = createPinnedLookup(options);
  const pinned = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const mod = url.protocol === "https:" ? https : http;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });

    return new Promise<Response>((resolve, reject) => {
      const req = mod.request(
        url,
        {
          method: init?.method ?? "GET",
          headers,
          // Node calls lookup(hostname, options, cb); our signature is compatible.
          lookup: lookup as unknown as net.LookupFunction,
          signal: init?.signal ?? undefined,
        },
        (res) => {
          const respHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) for (const item of v) respHeaders.append(k, item);
            else if (v !== undefined) respHeaders.set(k, v);
          }
          const status = res.statusCode ?? 502;
          const body = NULL_BODY_STATUS.has(status)
            ? null
            : (Readable.toWeb(res) as unknown as ReadableStream);
          if (body === null) res.resume();
          resolve(
            new Response(body, {
              status,
              statusText: res.statusMessage ?? "",
              headers: respHeaders,
            }),
          );
        },
      );
      req.on("error", reject);
      req.end();
    });
  }) as typeof fetch;
  return pinned;
}
