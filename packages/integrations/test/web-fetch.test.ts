import { describe, expect, it, vi } from "vitest";
import {
  checkUrlSafety,
  createWebFetchTool,
  fetchUrl,
  htmlToMarkdown,
  isPrivateOrReservedIP,
  WebFetchCache,
  wrapFetchOutput,
} from "../src/web/fetch/index.js";

describe("SSRF Protection (isPrivateOrReservedIP & checkUrlSafety)", () => {
  it("detects private, loopback, and link-local IPv4 addresses", () => {
    expect(isPrivateOrReservedIP("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIP("10.0.0.5")).toBe(true);
    expect(isPrivateOrReservedIP("172.16.1.1")).toBe(true);
    expect(isPrivateOrReservedIP("172.31.255.255")).toBe(true);
    expect(isPrivateOrReservedIP("192.168.1.100")).toBe(true);
    expect(isPrivateOrReservedIP("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIP("0.0.0.0")).toBe(true);
    expect(isPrivateOrReservedIP("224.0.0.1")).toBe(true); // multicast
    expect(isPrivateOrReservedIP("240.0.0.1")).toBe(true); // reserved

    // Public IPs are not private
    expect(isPrivateOrReservedIP("8.8.8.8")).toBe(false);
    expect(isPrivateOrReservedIP("1.1.1.1")).toBe(false);
    expect(isPrivateOrReservedIP("142.250.190.46")).toBe(false);
  });

  it("detects private and loopback IPv6 addresses", () => {
    expect(isPrivateOrReservedIP("::1")).toBe(true);
    expect(isPrivateOrReservedIP("fc00::1")).toBe(true);
    expect(isPrivateOrReservedIP("fd12:3456:789a::1")).toBe(true);
    expect(isPrivateOrReservedIP("fe80::1")).toBe(true);
    expect(isPrivateOrReservedIP("::ffff:127.0.0.1")).toBe(true); // mapped IPv4

    // Public IPv6
    expect(isPrivateOrReservedIP("2606:4700:4700::1111")).toBe(false);
  });

  it("blocks direct private IP URLs", async () => {
    const res = await checkUrlSafety(new URL("http://127.0.0.1:8080/secret"));
    expect(res.safe).toBe(false);
    expect(res.reason).toContain("POLICY_SSRF_BLOCKED");
  });

  it("blocks local hostnames and metadata endpoints", async () => {
    const resLocal = await checkUrlSafety(new URL("http://localhost:3000/api"));
    expect(resLocal.safe).toBe(false);
    expect(resLocal.reason).toContain("POLICY_SSRF_BLOCKED");

    const resInternal = await checkUrlSafety(new URL("http://metadata.google.internal/"));
    expect(resInternal.safe).toBe(false);
  });

  it("blocks domains resolving to private IPs via DNS lookup", async () => {
    const mockLookup = async () => [{ address: "192.168.0.50", family: 4 }];
    const res = await checkUrlSafety(new URL("http://legit-looking-domain.com/data"), {
      lookupFn: mockLookup,
    });
    expect(res.safe).toBe(false);
    expect(res.reason).toContain("POLICY_SSRF_BLOCKED");
  });

  it("allows public domain that resolves to public IP", async () => {
    const mockLookup = async () => [{ address: "93.184.216.34", family: 4 }];
    const res = await checkUrlSafety(new URL("https://example.com/index.html"), {
      lookupFn: mockLookup,
    });
    expect(res.safe).toBe(true);
  });

  it("enforces allowedDomains and deniedDomains", async () => {
    const mockLookup = async () => [{ address: "93.184.216.34", family: 4 }];

    // Denied domain check
    const denied = await checkUrlSafety(new URL("https://bad.example.com/api"), {
      lookupFn: mockLookup,
      deniedDomains: ["bad.example.com"],
    });
    expect(denied.safe).toBe(false);
    expect(denied.reason).toContain("POLICY_DOMAIN_DENIED");

    // Allowed domains check
    const allowed = await checkUrlSafety(new URL("https://docs.github.com/en"), {
      lookupFn: mockLookup,
      allowedDomains: ["github.com"],
    });
    expect(allowed.safe).toBe(true);

    const notInAllowList = await checkUrlSafety(new URL("https://other.com/foo"), {
      lookupFn: mockLookup,
      allowedDomains: ["github.com"],
    });
    expect(notInAllowList.safe).toBe(false);
    expect(notInAllowList.reason).toContain("POLICY_DOMAIN_NOT_ALLOWED");
  });

  it("permits private network when allowPrivateNetwork is true", async () => {
    const res = await checkUrlSafety(new URL("http://127.0.0.1:3000/metrics"), {
      allowPrivateNetwork: true,
    });
    expect(res.safe).toBe(true);
  });
});

describe("HTML to Markdown converter (htmlToMarkdown)", () => {
  it("converts headings, links, formatting, and code", () => {
    const html = `
      <html>
        <head><title>Test</title><style>.hidden { display: none; }</style></head>
        <body>
          <script>alert("evil");</script>
          <h1>API Reference</h1>
          <p>Welcome to <strong>Rylow</strong>, an <em>agentic</em> CLI.</p>
          <a href="https://example.com/docs">Documentation</a>
          <pre><code class="language-ts">const a: number = 42;</code></pre>
          <ul>
            <li>Fast</li>
            <li>Secure</li>
          </ul>
        </body>
      </html>
    `;

    const md = htmlToMarkdown(html);
    expect(md).not.toContain("alert");
    expect(md).not.toContain("<style>");
    expect(md).toContain("# API Reference");
    expect(md).toContain("**Rylow**");
    expect(md).toContain("*agentic*");
    expect(md).toContain("[Documentation](https://example.com/docs)");
    expect(md).toContain("```ts\nconst a: number = 42;\n```");
    expect(md).toContain("- Fast");
    expect(md).toContain("- Secure");
  });

  it("decodes HTML entities properly", () => {
    const html = "<p>&lt;div&gt; &amp; &quot;quotes&#39; &copy;</p>";
    const md = htmlToMarkdown(html);
    expect(md).toContain("<div> & \"quotes'");
  });
});

describe("fetchUrl & web_fetch Tool", () => {
  const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

  it("blocks URLs containing secrets (POLICY_SECRET_IN_URL)", async () => {
    const secretUrl =
      "https://example.com/api?token=sk-ant-api03-abcdef123456789012345678901234567890";
    await expect(fetchUrl({ url: secretUrl })).rejects.toThrow("POLICY_SECRET_IN_URL");
  });

  it("blocks redirects that point to private IP (SSRF guard)", async () => {
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url === "https://public.site/redirect") {
        return new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data" },
        });
      }
      return new Response("OK", { status: 200 });
    });

    await expect(
      fetchUrl(
        { url: "https://public.site/redirect" },
        { fetchFn: mockFetch, lookupFn: publicLookup },
      ),
    ).rejects.toThrow("POLICY_SSRF_BLOCKED");
  });

  it("fetches, converts HTML, redacts content secrets, and wraps untrusted output", async () => {
    const htmlBody = `
      <h1>Hello World</h1>
      <p>Here is an API key: sk-ant-api03-abcdef123456789012345678901234567890</p>
    `;

    const mockFetch = vi.fn().mockResolvedValue(
      new Response(htmlBody, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );

    const tool = createWebFetchTool({ fetchFn: mockFetch, lookupFn: publicLookup });
    const result = await tool.execute({ url: "https://example.com/page" });

    expect(result.status).toBe(200);
    expect(result.contentType).toContain("text/html");
    expect(result.content).toContain('<untrusted source="web_fetch:example.com">');
    expect(result.content).toContain("# Hello World");
    expect(result.content).not.toContain("sk-ant-api03");
    expect(result.content).toContain("[REDACTED:ANTHROPIC_KEY]");

    const wrappedDirect = wrapFetchOutput(result);
    expect(wrappedDirect).toContain('<untrusted source="web_fetch:example.com">');
  });

  it("truncates content exceeding maxBytes limit", async () => {
    const largeBody = "A".repeat(500);
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(largeBody, {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
    );

    const result = await fetchUrl(
      { url: "https://example.com/big", maxBytes: 100, format: "raw" },
      { fetchFn: mockFetch, lookupFn: publicLookup },
    );

    expect(result.truncated).toBe(true);
    expect(result.content.length).toBe(100);
  });

  it("caches successful requests within TTL", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response("Cached content", {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
    );

    const cache = new WebFetchCache(60000);
    const options = { fetchFn: mockFetch, lookupFn: publicLookup };

    // First call
    const res1 = await fetchUrl({ url: "https://example.com/data" }, options, undefined, cache);
    expect(res1.content).toBe("Cached content");
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Second call should hit cache
    const res2 = await fetchUrl({ url: "https://example.com/data" }, options, undefined, cache);
    expect(res2.content).toBe("Cached content");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
