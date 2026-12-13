import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DuckDuckGoSearchAdapter, parseDuckDuckGoHtml } from "../src/web/search/duckduckgo.js";

const html = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "ddg-results.html"),
  "utf8",
);

describe("DuckDuckGo keyless search backend (P09-T03)", () => {
  it("parses organic results, unwraps redirects, skips ads and non-http links", () => {
    expect(parseDuckDuckGoHtml(html)).toEqual([
      {
        title: "Example & Docs",
        url: "https://example.com/docs?a=1&b=2",
        snippet: "The example documentation & guides.",
      },
      { title: "Rylow Guide", url: "https://rylow.dev/guide", snippet: "How to use Rylow." },
    ]);
  });

  it("caps results", () => {
    expect(parseDuckDuckGoHtml(html, 1)).toHaveLength(1);
  });

  it("searches through the injected fetch and labels the provider", async () => {
    let requested = "";
    const fetchFn = (async (u: string) => {
      requested = u;
      return new Response(html, { status: 200 });
    }) as unknown as typeof fetch;
    const out = await new DuckDuckGoSearchAdapter({ fetchFn }).search({
      query: "rylow agent",
      maxResults: 5,
      site: "rylow.dev",
    });
    expect(out.provider).toBe("duckduckgo");
    expect(out.results).toHaveLength(2);
    const url = new URL(requested);
    expect(url.origin + url.pathname).toBe("https://html.duckduckgo.com/html/");
    expect(url.searchParams.get("q")).toBe("rylow agent site:rylow.dev");
  });

  it("fails with a clear error when the layout changed or a challenge is served", async () => {
    const fetchFn = (async () =>
      new Response("<html><body>Please verify you are human</body></html>", {
        status: 200,
      })) as unknown as typeof fetch;
    await expect(
      new DuckDuckGoSearchAdapter({ fetchFn }).search({ query: "x", maxResults: 5 }),
    ).rejects.toThrow(/no parsable results/);
  });

  it("fails on HTTP errors instead of returning nothing", async () => {
    const fetchFn = (async () =>
      new Response("", {
        status: 429,
        statusText: "Too Many Requests",
      })) as unknown as typeof fetch;
    await expect(
      new DuckDuckGoSearchAdapter({ fetchFn }).search({ query: "x", maxResults: 5 }),
    ).rejects.toThrow(/429/);
  });
});
