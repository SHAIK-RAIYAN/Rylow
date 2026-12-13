import { RYLOW_VERSION } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import {
  BraveSearchAdapter,
  createWebSearchTool,
  ExaSearchAdapter,
  resolveSearchAdapter,
  SearxngSearchAdapter,
  TavilySearchAdapter,
} from "../src/web/search/index.js";

describe("Web Search Adapters (M5-T01)", () => {
  it("BraveSearchAdapter formats REST query, sends headers, and normalizes output", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};

    const fakeFetch: typeof fetch = async (input, init) => {
      capturedUrl = input.toString();
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          web: {
            results: [
              {
                title: "TypeScript Documentation",
                url: "https://www.typescriptlang.org/docs/",
                description: "The official TypeScript documentation and tutorials.",
                page_age: "2026-10-01",
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const adapter = new BraveSearchAdapter({
      apiKey: "brave_test_key_123",
      fetchFn: fakeFetch,
    });

    const output = await adapter.search({
      query: "typescript generics",
      maxResults: 5,
      site: "typescriptlang.org",
      recencyDays: 7,
    });

    expect(output.provider).toBe("brave");
    expect(output.results.length).toBe(1);
    expect(output.results[0]?.title).toBe("TypeScript Documentation");
    expect(output.results[0]?.url).toBe("https://www.typescriptlang.org/docs/");
    expect(output.results[0]?.snippet).toContain("official TypeScript documentation");
    expect(output.results[0]?.published).toBe("2026-10-01");

    expect(capturedUrl).toContain("q=typescript+generics+site%3Atypescriptlang.org");
    expect(capturedUrl).toContain("count=5");
    expect(capturedUrl).toContain("freshness=pw");
    expect(capturedHeaders["X-Subscription-Token"]).toBe("brave_test_key_123");
    expect(capturedHeaders["User-Agent"]).toContain(`rylow/${RYLOW_VERSION}`);
  });

  it("TavilySearchAdapter formats POST body and normalizes output", async () => {
    let capturedBody: Record<string, unknown> = {};

    const fakeFetch: typeof fetch = async (_input, init) => {
      capturedBody = JSON.parse(init?.body as string);
      return new Response(
        JSON.stringify({
          results: [
            {
              title: "Vitest Testing Guide",
              url: "https://vitest.dev/guide/",
              content: "Fast unit testing framework powered by Vite.",
              published_date: "2026-11-01",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const adapter = new TavilySearchAdapter({
      apiKey: "tvly_test_key_abc",
      fetchFn: fakeFetch,
    });

    const output = await adapter.search({
      query: "vitest guide",
      maxResults: 3,
      recencyDays: 14,
    });

    expect(output.provider).toBe("tavily");
    expect(output.results.length).toBe(1);
    expect(output.results[0]?.title).toBe("Vitest Testing Guide");
    expect(output.results[0]?.snippet).toBe("Fast unit testing framework powered by Vite.");

    expect(capturedBody.api_key).toBe("tvly_test_key_abc");
    expect(capturedBody.query).toBe("vitest guide");
    expect(capturedBody.max_results).toBe(3);
    expect(capturedBody.days).toBe(14);
  });

  it("ExaSearchAdapter formats JSON request with domain and date filters", async () => {
    let capturedBody: Record<string, unknown> = {};
    let capturedHeaders: Record<string, string> = {};

    const fakeFetch: typeof fetch = async (_input, init) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(init?.body as string);
      return new Response(
        JSON.stringify({
          results: [
            {
              title: "Node.js 24 Release",
              url: "https://nodejs.org/en/blog/release/v24.0.0",
              text: "Node.js v24 features built-in SQLite and require(ESM).",
              publishedDate: "2026-10-15",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const adapter = new ExaSearchAdapter({
      apiKey: "exa_test_key_xyz",
      fetchFn: fakeFetch,
    });

    const output = await adapter.search({
      query: "nodejs 24 features",
      maxResults: 8,
      site: "nodejs.org",
      recencyDays: 30,
    });

    expect(output.provider).toBe("exa");
    expect(output.results.length).toBe(1);
    expect(output.results[0]?.title).toBe("Node.js 24 Release");
    expect(output.results[0]?.snippet).toContain("built-in SQLite");

    expect(capturedHeaders["x-api-key"]).toBe("exa_test_key_xyz");
    expect(capturedBody.query).toBe("nodejs 24 features");
    expect(capturedBody.numResults).toBe(8);
    expect(capturedBody.includeDomains).toEqual(["nodejs.org"]);
    expect(typeof capturedBody.startPublishedDate).toBe("string");
  });

  it("SearxngSearchAdapter supports zero-cost self-hosted search without API keys", async () => {
    let capturedUrl = "";

    const fakeFetch: typeof fetch = async (input) => {
      capturedUrl = input.toString();
      return new Response(
        JSON.stringify({
          results: [
            {
              title: "SearXNG Meta Search",
              url: "https://docs.searxng.org",
              content: "A free internet metasearch engine.",
              publishedDate: "2026-09-01",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const adapter = new SearxngSearchAdapter({
      baseUrl: "http://127.0.0.1:8888",
      fetchFn: fakeFetch,
    });

    const output = await adapter.search({
      query: "searxng privacy",
      maxResults: 5,
      recencyDays: 1,
    });

    expect(output.provider).toBe("searxng");
    expect(output.results.length).toBe(1);
    expect(output.results[0]?.title).toBe("SearXNG Meta Search");
    expect(capturedUrl).toContain("http://127.0.0.1:8888/search");
    expect(capturedUrl).toContain("format=json");
    expect(capturedUrl).toContain("time_range=day");
  });

  it("resolveSearchAdapter selects configured provider and respects auto precedence order", () => {
    // Explicit provider selection
    const brave = resolveSearchAdapter({ provider: "brave", apiKey: "bk" });
    expect(brave?.name).toBe("brave");

    const tavily = resolveSearchAdapter({ provider: "tavily", apiKey: "tk" });
    expect(tavily?.name).toBe("tavily");

    const exa = resolveSearchAdapter({ provider: "exa", apiKey: "ek" });
    expect(exa?.name).toBe("exa");

    const searx = resolveSearchAdapter({
      provider: "searxng",
      searxngUrl: "http://localhost:8080",
    });
    expect(searx?.name).toBe("searxng");

    // Auto resolution priority: Brave > Tavily > Exa > SearXNG
    const autoBrave = resolveSearchAdapter({
      provider: "auto",
      env: {
        BRAVE_API_KEY: "bk",
        TAVILY_API_KEY: "tk",
      } as NodeJS.ProcessEnv,
    });
    expect(autoBrave?.name).toBe("brave");

    const autoTavily = resolveSearchAdapter({
      provider: "auto",
      env: {
        TAVILY_API_KEY: "tk",
        EXA_API_KEY: "ek",
      } as NodeJS.ProcessEnv,
    });
    expect(autoTavily?.name).toBe("tavily");

    const autoExa = resolveSearchAdapter({
      provider: "auto",
      env: {
        EXA_API_KEY: "ek",
        SEARXNG_URL: "http://localhost:8080",
      } as NodeJS.ProcessEnv,
    });
    expect(autoExa?.name).toBe("exa");

    const autoSearx = resolveSearchAdapter({
      provider: "auto",
      env: { SEARXNG_URL: "http://localhost:8080" } as NodeJS.ProcessEnv,
    });
    expect(autoSearx?.name).toBe("searxng");

    // Empty/none
    const none = resolveSearchAdapter({
      provider: "auto",
      env: {} as NodeJS.ProcessEnv,
    });
    expect(none).toBeNull();
  });

  it("createWebSearchTool enforces R2 risk, prevents secret in query (T-SE-4), and wraps untrusted output", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          web: {
            results: [
              {
                title: "Docs for API",
                url: "https://example.com",
                description:
                  "Contains secret sk-proj-1234567890abcdef1234567890abcdef in snippet text.",
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const adapter = new BraveSearchAdapter({
      apiKey: "valid_key",
      fetchFn: fakeFetch,
    });

    const tool = createWebSearchTool(adapter);
    expect(tool.contract.name).toBe("web_search");
    expect(tool.contract.risk).toBe("R2");
    expect(tool.contract.concurrencySafe).toBe(true);

    // Threat model check: Query containing high-entropy secret must be rejected immediately
    await expect(
      tool.execute({
        query: "look up api key sk-proj-1234567890abcdef1234567890abcdef on github",
      }),
    ).rejects.toThrow("POLICY_SECRET_IN_URL");

    // Valid query: output is secret-redacted and wrapped in <untrusted>
    const res = await tool.execute({ query: "public documentation query" });
    expect(res.provider).toBe("brave");
    expect(res.results.length).toBe(1);

    // Untrusted tag wrapper verification
    expect(res.content).toContain('<untrusted source="web_search:brave">');
    expect(res.content).toContain("</untrusted>");

    // Secret redaction in snippet verification
    expect(res.content).not.toContain("sk-proj-1234567890abcdef1234567890abcdef");
    expect(res.content).toContain("[REDACTED:OPENAI_KEY]");
  });
});
