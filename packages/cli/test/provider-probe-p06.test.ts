import * as os from "node:os";
import * as path from "node:path";
import { CredentialManager, MockKeyringAdapter, ProviderRegistry } from "@rylow/ai";
import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";
import { runProviderCommand } from "../src/commands/provider.js";

function io() {
  let out = "";
  return {
    io: {
      stdout: {
        write: (s: string) => {
          out += s;
          return true;
        },
      },
      stderr: { write: () => true },
    },
    out: () => out,
  };
}

function keyedRegistry(): ProviderRegistry {
  const registry = new ProviderRegistry({
    credentialManager: new CredentialManager({
      keyring: Object.assign(new MockKeyringAdapter(), { isMockAvailable: false }),
      credentialsPath: path.join(os.tmpdir(), `rylow-probe-${Date.now()}.json`),
    }),
  });
  const orig = registry.resolveProviderAsync.bind(registry);
  registry.resolveProviderAsync = (id: string) => orig(id, "sk-ant-test-123456");
  const origKey = registry.resolveApiKeyAsync.bind(registry);
  registry.resolveApiKeyAsync = (id: string) => origKey(id, "sk-ant-test-123456");
  return registry;
}

describe("provider test / list fixes (P06-T15)", () => {
  it("Anthropic probe sends anthropic-version; streams ask for 64 output tokens", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body?: unknown }> = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (String(url).endsWith("/models")) return new Response(JSON.stringify({ data: [] }));
      return new Response(
        'event: message_start\ndata: {"type":"message_start","message":{"id":"m","model":"x","usage":{"input_tokens":1}}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
      );
    }) as unknown as typeof fetch;

    const h = io();
    await runProviderCommand(parseArgs(["provider", "test", "anthropic", "--allow-paid"]), h.io, {
      registry: keyedRegistry(),
      fetchFn,
    });
    const probe = calls.find((c) => c.url.endsWith("/models"));
    expect(probe?.headers["anthropic-version"]).toBe("2023-06-01");
    const streams = calls.filter((c) => c.url.endsWith("/messages"));
    expect(streams.length).toBeGreaterThan(0);
    for (const s of streams) expect((s.body as { max_tokens?: number }).max_tokens).toBe(64);
  });

  it("provider list shows google once; the gemini alias still resolves", async () => {
    const registry = keyedRegistry();
    const list = io();
    await runProviderCommand(parseArgs(["provider", "list", "--json"]), list.io, { registry });
    const ids = (JSON.parse(list.out()) as Array<{ id: string }>).map((p) => p.id);
    expect(ids).toContain("google");
    expect(ids).not.toContain("gemini");

    const show = io();
    const code = await runProviderCommand(parseArgs(["provider", "show", "gemini"]), show.io, {
      registry,
    });
    expect(code).toBe(0);
  });
});
