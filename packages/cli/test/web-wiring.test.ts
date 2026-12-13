import type { SessionStore } from "@rylow/core";
import { DEFAULT_SETTINGS, type Settings, settingsSchema } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import { createToolRegistry } from "../src/runtime/tools.js";

const session = {} as SessionStore;
const ctx = () =>
  ({
    session,
    signal: new AbortController().signal,
    callId: "c",
    projectRoot: process.cwd(),
  }) as never;

function settings(web: Record<string, unknown> = {}): Settings {
  return settingsSchema.parse({ ...DEFAULT_SETTINGS, web: { ...DEFAULT_SETTINGS.web, ...web } });
}

async function build(s: Settings, env: NodeJS.ProcessEnv, extra = {}) {
  const warnings: string[] = [];
  const built = await createToolRegistry({
    workspaceRoot: process.cwd(),
    settings: s,
    session,
    env,
    onWarning: (m) => warnings.push(m),
    ...extra,
  });
  return { built, warnings, names: built.registry.list().map((t) => t.contract.name) };
}

const DDG_HTML = `<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2F">Example</a>
<a class="result__snippet" href="x">An example &amp; snippet</a>`;

describe("web tools wiring (P09-T03)", () => {
  it("registers web_fetch with no configuration", async () => {
    const r = await build(settings(), {});
    expect(r.names).toContain("web_fetch");
    expect(r.built.registry.get("web_fetch")?.contract.risk).toBe("R2");
    await r.built.dispose();
  });

  it("uses the keyless DuckDuckGo backend with a fake fetch and labels the source", async () => {
    const fetchFn = (async () =>
      new Response(DDG_HTML, { status: 200 })) as unknown as typeof fetch;
    const r = await build(settings(), {}, { fetchFn });
    const tool = r.built.registry.get("web_search");
    expect(tool?.contract.risk).toBe("R2");
    const res = await tool?.execute({ query: "example", maxResults: 5 }, ctx());
    expect(res?.ok).toBe(true);
    const data = res?.data as { provider: string; content: string };
    expect(data.provider).toBe("duckduckgo");
    expect(data.content).toContain('<untrusted source="web_search:duckduckgo">');
    expect(data.content).toContain("https://example.com/");
    await r.built.dispose();
  });

  it("surfaces backend failures as a tool error, not a crash", async () => {
    const fetchFn = (async () =>
      new Response("<html>challenge</html>", { status: 200 })) as unknown as typeof fetch;
    const r = await build(settings(), {}, { fetchFn });
    const res = await r.built.registry
      .get("web_search")
      ?.execute({ query: "q", maxResults: 5 }, ctx());
    expect(res?.ok).toBe(false);
    expect(res?.error).toContain("no parsable results");
    await r.built.dispose();
  });

  it("allowKeylessSearch=false removes web_search when no key is set", async () => {
    const r = await build(settings({ allowKeylessSearch: false }), {});
    expect(r.names).not.toContain("web_search");
    expect(r.names).toContain("web_fetch");
    await r.built.dispose();
  });

  it("a key in the environment selects the keyed backend", async () => {
    let seen = "";
    const fetchFn = (async (u: string) => {
      seen = u;
      return new Response(JSON.stringify({ web: { results: [] } }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await build(settings(), { BRAVE_API_KEY: "k" }, { fetchFn });
    await r.built.registry.get("web_search")?.execute({ query: "q", maxResults: 5 }, ctx());
    expect(seen).toContain("api.search.brave.com");
    await r.built.dispose();
  });

  it("an explicit provider without its key warns instead of silently using DuckDuckGo", async () => {
    const r = await build(settings({ searchProvider: "tavily" }), {});
    expect(r.names).not.toContain("web_search");
    expect(r.warnings.join("\n")).toContain("TAVILY_API_KEY");
    await r.built.dispose();
  });

  it("web.enabled=false registers no web tools", async () => {
    const r = await build(settings({ enabled: false }), {});
    expect(r.names).not.toContain("web_fetch");
    expect(r.names).not.toContain("web_search");
    await r.built.dispose();
  });

  it("web_fetch keeps its SSRF guard through the wrapper", async () => {
    const r = await build(settings(), {});
    const res = await r.built.registry
      .get("web_fetch")
      ?.execute({ url: "http://127.0.0.1:9/x", format: "markdown", maxBytes: 1000 }, ctx());
    expect(res?.ok).toBe(false);
    expect(res?.error).toMatch(/SSRF|private|blocked/i);
    await r.built.dispose();
  });

  it("web_fetch returns untrusted-wrapped content once, through a fake transport", async () => {
    const fetchFn = (async () =>
      new Response("<html><body><p>hello page</p></body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      })) as unknown as typeof fetch;
    const r = await build(
      settings(),
      {},
      { fetchFn, lookupFn: async () => [{ address: "93.184.216.34", family: 4 }] },
    );
    const res = await r.built.registry
      .get("web_fetch")
      ?.execute({ url: "https://example.com/", format: "markdown", maxBytes: 1000 }, ctx());
    expect(res?.ok).toBe(true);
    const data = res?.data as Record<string, unknown>;
    expect(String(data.content)).toContain('<untrusted source="web_fetch:example.com">');
    expect(data.wrappedContent).toBeUndefined();
    await r.built.dispose();
  });
});
