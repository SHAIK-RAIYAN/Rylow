import type { ToolRegistry } from "@rylow/core";
import {
  createWebFetchTool,
  createWebSearchTool,
  DuckDuckGoSearchAdapter,
  resolveSearchAdapter,
  type WebFetchToolOutput,
  type WebSearchAdapter,
} from "@rylow/integrations";
import type { Settings } from "@rylow/protocol";
import { wrapIntegrationTool } from "./integration-tool.js";

export interface WebToolsOptions {
  registry: ToolRegistry;
  settings: Settings;
  env: NodeJS.ProcessEnv;
  onWarning: (msg: string) => void;
  /** Injected for tests; web tools use real network otherwise. */
  fetchFn?: typeof fetch | undefined;
  lookupFn?: ((hostname: string) => Promise<{ address: string; family: number }[]>) | undefined;
}

const KEY_ENV: Record<string, string> = {
  brave: "BRAVE_API_KEY",
  tavily: "TAVILY_API_KEY",
  exa: "EXA_API_KEY",
};

/**
 * Picks the web_search backend: the configured provider, else the first keyed
 * backend found in the environment, else the keyless DuckDuckGo fallback
 * (unless web.allowKeylessSearch is false). Returns undefined when none.
 */
export function pickSearchBackend(
  settings: Settings,
  env: NodeJS.ProcessEnv,
  onWarning: (msg: string) => void,
  fetchFn?: typeof fetch,
): WebSearchAdapter | undefined {
  const web = settings.web;
  const provider = web.searchProvider;
  const common = { env, searxngUrl: web.searxngUrl, timeoutMs: web.fetchTimeoutMs, fetchFn };

  if (provider !== "auto") {
    const keyVar = KEY_ENV[provider];
    if (keyVar && !env[keyVar]) {
      onWarning(
        `web_search is unavailable: web.searchProvider is "${provider}" but ${keyVar} is not set.`,
      );
      return undefined;
    }
    if (provider === "searxng" && !web.searxngUrl && !env.SEARXNG_URL) {
      onWarning(
        'web_search is unavailable: web.searchProvider is "searxng" but no web.searxngUrl or SEARXNG_URL is set.',
      );
      return undefined;
    }
    return resolveSearchAdapter({ ...common, provider }) ?? undefined;
  }

  const keyed = resolveSearchAdapter({ ...common, provider: "auto" });
  if (keyed) return keyed;
  if (web.allowKeylessSearch !== false) {
    return new DuckDuckGoSearchAdapter({ fetchFn, timeoutMs: web.fetchTimeoutMs });
  }
  return undefined;
}

/** Hosts web.allowGitHubRead=false blocks for web_fetch. */
const GITHUB_HOSTS = [
  "github.com",
  "api.github.com",
  "raw.githubusercontent.com",
  "gist.github.com",
  "gist.githubusercontent.com",
  "objects.githubusercontent.com",
];

/** Registers web_fetch (always, unless web.enabled is false) and web_search (when a backend exists). */
export function registerWebTools(opts: WebToolsOptions): void {
  const { registry, settings } = opts;
  if (!settings.web.enabled) return;

  const fetchTool = createWebFetchTool({
    allowPrivateNetwork: settings.web.allowPrivateNetwork,
    allowedDomains: settings.web.allowedDomains,
    deniedDomains: [
      ...settings.web.deniedDomains,
      ...(settings.web.allowGitHubRead ? [] : GITHUB_HOSTS),
    ],
    maxFetchBytes: settings.web.maxFetchBytes,
    timeoutMs: settings.web.fetchTimeoutMs,
    fetchFn: opts.fetchFn,
    ...(opts.lookupFn ? { lookupFn: opts.lookupFn } : {}),
  });
  registry.register(
    wrapIntegrationTool({
      contract: fetchTool.contract,
      execute: fetchTool.execute,
      // content is already the untrusted-wrapped text; do not send it twice.
      project: (d: WebFetchToolOutput) => {
        const { wrappedContent: _dup, ...rest } = d;
        return rest;
      },
    }),
  );

  const adapter = pickSearchBackend(settings, opts.env, opts.onWarning, opts.fetchFn);
  if (adapter) {
    const searchTool = createWebSearchTool(adapter);
    registry.register(
      wrapIntegrationTool({ contract: searchTool.contract, execute: searchTool.execute }),
    );
  }
}
