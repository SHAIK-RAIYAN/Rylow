import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkUrlSafety,
  createPinnedFetch,
  createPinnedLookup,
  fetchUrl,
  isPrivateOrReservedIP,
  parseIPv6,
} from "../src/web/fetch/index.js";

describe("SSRF IPv6 handling (P08-T05)", () => {
  it.each([
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:7f00:1]/",
    "http://[::ffff:a00:1]/",
    "http://[::ffff:a9fe:a9fe]/",
    "http://[64:ff9b::7f00:1]/",
    "http://[64:ff9b::a9fe:a9fe]/",
    "http://[64:ff9b:1::1]/",
    "http://[::127.0.0.1]/",
    "http://[::7f00:1]/",
    "http://[::]/",
    "http://[::1]/",
    "http://[0:0:0:0:0:0:0:1]/",
    "http://[fd00::1]/",
    "http://[fc00::1]/",
    "http://[fe80::1]/",
    "http://[febf::1]/",
    "http://[fec0::1]/",
    "http://[ff02::1]/",
    "http://[2002:7f00:1::]/",
    "http://[2001:db8::1]/",
    "http://169.254.169.254/",
    "http://100.64.0.1/",
    "http://198.18.0.1/",
    "http://198.19.255.255/",
    "http://0.0.0.0/",
    "http://0.1.2.3/",
    "http://2130706433/",
    "http://0x7f.1/",
  ])("%s is not safe", async (url) => {
    const res = await checkUrlSafety(new URL(url));
    expect(res.safe).toBe(false);
  });

  it.each([
    "http://[2606:4700:4700::1111]/",
    "http://[::ffff:8.8.8.8]/",
    "http://[::ffff:808:808]/",
    "http://[64:ff9b::808:808]/",
    "http://8.8.8.8/",
    "http://100.63.255.255/",
    "http://198.20.0.1/",
  ])("%s is safe", async (url) => {
    const res = await checkUrlSafety(new URL(url));
    expect(res.safe).toBe(true);
  });

  it("parses hextets, compression and dotted tails", () => {
    expect(parseIPv6("::1")).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(parseIPv6("::ffff:1.2.3.4")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x102, 0x304]);
    expect(parseIPv6("1:2:3:4:5:6:7:8")).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(parseIPv6("fe80::1%eth0")?.[0]).toBe(0xfe80);
    expect(parseIPv6("1::2::3")).toBeNull();
    expect(parseIPv6("1:2:3:4:5:6:7:8:9")).toBeNull();
    expect(parseIPv6("12345::")).toBeNull();
  });

  it("fails closed on things that are not IP literals", () => {
    expect(isPrivateOrReservedIP("not-an-ip")).toBe(true);
  });
});

describe("pinned connect-time lookup (P08-T05)", () => {
  const run = (
    lookup: ReturnType<typeof createPinnedLookup>,
    host: string,
    all = false,
  ): Promise<{ err: Error | null; result: unknown }> =>
    new Promise((resolve) => {
      lookup(host, { all }, (err, address, family) =>
        resolve({ err, result: all ? address : [address, family] }),
      );
    });

  it("returns the vetted public address", async () => {
    const lookup = createPinnedLookup({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    expect((await run(lookup, "example.com")).result).toEqual(["93.184.216.34", 4]);
    expect((await run(lookup, "example.com", true)).result).toEqual([
      { address: "93.184.216.34", family: 4 },
    ]);
  });

  it("rejects a rebinding answer that is private at connect time", async () => {
    // The pre-check saw a public IP; the connect-time resolution answers with loopback.
    const answers = [
      [{ address: "93.184.216.34", family: 4 }],
      [{ address: "127.0.0.1", family: 4 }],
    ];
    let call = 0;
    const resolve = async () => answers[Math.min(call++, 1)] ?? [];
    const pre = await checkUrlSafety(new URL("http://rebind.example/"), { lookupFn: resolve });
    expect(pre.safe).toBe(true);
    const lookup = createPinnedLookup({ resolve });
    const { err } = await run(lookup, "rebind.example");
    expect(err?.message).toContain("POLICY_SSRF_BLOCKED");
  });

  it("rejects when any answer is private, and private IP literals", async () => {
    const mixed = createPinnedLookup({
      resolve: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "::ffff:7f00:1", family: 6 },
      ],
    });
    expect((await run(mixed, "mixed.example", true)).err).not.toBeNull();
    const literal = createPinnedLookup();
    expect((await run(literal, "169.254.169.254")).err?.message).toContain("POLICY_SSRF_BLOCKED");
  });

  it("allowPrivateNetwork lifts the connect-time check", async () => {
    const lookup = createPinnedLookup({ allowPrivateNetwork: true });
    expect((await run(lookup, "127.0.0.1")).err).toBeNull();
  });
});

describe("default transport is pinned (P08-T05)", () => {
  let server: http.Server | undefined;
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  async function start(): Promise<number> {
    server = http.createServer((req, res) => {
      if (req.url === "/redir") {
        res.writeHead(302, { location: "http://169.254.169.254/latest" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("hello from local");
    });
    await new Promise<void>((r) => server?.listen(0, "127.0.0.1", () => r()));
    return (server.address() as AddressInfo).port;
  }

  it("blocks a loopback connect that slips past the URL pre-check", async () => {
    const port = await start();
    // A hostname the pre-check resolves as public but which actually reaches loopback:
    // the connect-time lookup answers 127.0.0.1 and must be refused.
    const resolve = async (h: string) =>
      h === "sneaky.example" ? [{ address: "127.0.0.1", family: 4 }] : [];
    const pinned = createPinnedFetch({ resolve });
    await expect(pinned(`http://sneaky.example:${port}/`)).rejects.toThrow(/POLICY_SSRF_BLOCKED/);
  });

  it("fetches normally when private networks are allowed", async () => {
    const port = await start();
    const out = await fetchUrl(
      { url: `http://127.0.0.1:${port}/`, format: "text", maxBytes: 1000 },
      { allowPrivateNetwork: true },
    );
    expect(out.status).toBe(200);
    expect(out.content).toBe("hello from local");
  });

  it("re-validates every redirect hop", async () => {
    const port = await start();
    // Initial hop allowed via a public-looking host mapped by the mock fetch; the redirect
    // target is the cloud metadata address and must be refused.
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return new Response(null, {
        status: 302,
        headers: { location: `http://169.254.169.254:${port}/latest` },
      });
    }) as unknown as typeof fetch;
    await expect(
      fetchUrl({ url: "http://93.184.216.34/", format: "text", maxBytes: 100 }, { fetchFn }),
    ).rejects.toThrow(/POLICY_SSRF_BLOCKED/);
    expect(calls).toBe(1);
  });
});
