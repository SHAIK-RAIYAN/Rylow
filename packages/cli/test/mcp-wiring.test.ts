import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { SessionStore } from "@rylow/core";
import { computeServerConfigHash } from "@rylow/integrations";
import { DEFAULT_SETTINGS, type Settings, settingsSchema } from "@rylow/protocol";
import { createFakeMcpServerScript } from "@rylow/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createToolRegistry } from "../src/runtime/tools.js";

let dir: string;
let script: string;
const disposers: Array<() => Promise<void>> = [];

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-mcpw-"));
  script = await createFakeMcpServerScript(path.join(dir, "fake-mcp.mjs"));
});
afterEach(async () => {
  for (const d of disposers.splice(0)) await d();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function settingsWith(servers: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return settingsSchema.parse({
    ...DEFAULT_SETTINGS,
    mcp: { ...DEFAULT_SETTINGS.mcp, servers, ...extra },
  }) as Settings;
}

const fakeCfg = () => ({ type: "stdio", command: process.execPath, args: [script] });
const session = {} as SessionStore;
const ctx = () =>
  ({ session, signal: new AbortController().signal, callId: "c", projectRoot: dir }) as never;

async function build(
  settings: Settings,
  extra: Partial<Parameters<typeof createToolRegistry>[0]> = {},
) {
  const warnings: string[] = [];
  const built = await createToolRegistry({
    workspaceRoot: dir,
    settings,
    session,
    onWarning: (m) => warnings.push(m),
    mcpStartTimeoutMs: 15_000,
    ...extra,
  });
  disposers.push(built.dispose);
  return { built, warnings };
}

describe("MCP wiring (UX3-B7)", () => {
  it("registers read-only resource tools and reports no changed tools", async () => {
    const { built } = await build(settingsWith({ fake: fakeCfg() }));
    expect(built.registry.get("mcp_resource_list")?.contract.risk).toBe("R0");
    expect(built.registry.get("mcp_resource_read")?.contract.risk).toBe("R0");
    expect(built.mcp.blockedTools()).toEqual([]);
    expect(await built.mcp.approveChanges()).toBe("No changed tools to approve.");
  });
});

describe("MCP wiring (P09-T02)", () => {
  it("exposes mcp__fake__echo with the server's schema and untrusted output", async () => {
    const { built, warnings } = await build(settingsWith({ fake: fakeCfg() }));
    expect(warnings).toEqual([]);
    const spec = built.registry.toToolSpecs().find((s) => s.name === "mcp__fake__echo");
    expect(spec).toBeDefined();
    expect((spec?.inputSchema.properties as Record<string, unknown> | undefined)?.text).toEqual({
      type: "string",
    });
    const tool = built.registry.get("mcp__fake__echo");
    expect(tool?.contract.risk).toBe("R2");
    const res = await tool?.execute({ text: "hello" }, ctx());
    expect(res?.ok).toBe(true);
    const content = (res?.data as { content: string } | undefined)?.content;
    expect(content).toContain("Echo: hello");
    expect(content).toContain('<untrusted source="mcp:fake/echo">');
    expect(built.mcp.status()).toEqual([
      expect.objectContaining({ name: "fake", state: "connected", scope: "user" }),
    ]);
    expect(built.mcp.status()[0]?.tools).toBeGreaterThan(1);
  });

  it("a failing server warns and the others still work", async () => {
    const { built, warnings } = await build(
      settingsWith({
        fake: fakeCfg(),
        broken: { type: "stdio", command: path.join(dir, "no-such-binary") },
      }),
    );
    expect(warnings.some((w) => w.startsWith("MCP server broken failed to start:"))).toBe(true);
    expect(built.registry.has("mcp__fake__echo")).toBe(true);
    const states = Object.fromEntries(built.mcp.status().map((s) => [s.name, s.state]));
    expect(states).toEqual({ fake: "connected", broken: "failed" });
  });

  it("project-scope servers stay unstarted until approved", async () => {
    const settings = settingsWith({ fake: fakeCfg() });
    const origins = new Map([["mcp.servers.fake.command", { scope: "project" }]]);
    const { built, warnings } = await build(settings, { origins, trusted: true, rylowHome: dir });
    expect(built.registry.has("mcp__fake__echo")).toBe(false);
    expect(built.mcp.status()[0]?.state).toBe("unapproved");
    expect(warnings.join("\n")).toContain("not approved");

    // Approval is keyed by project + config hash.
    const res = await built.mcp.approve("fake");
    expect(res.ok).toBe(true);
    const saved = JSON.parse(await fs.readFile(path.join(dir, "settings.json"), "utf8"));
    const hash = computeServerConfigHash(fakeCfg() as never);
    expect(Object.keys(saved.mcp.approvedProjectServers)[0]).toMatch(new RegExp(`:${hash}$`));
    await built.mcp.refresh();
    expect(built.registry.has("mcp__fake__echo")).toBe(true);
  });

  it("an untrusted workspace never starts a project server even with an approval entry", async () => {
    const settings = settingsWith({ fake: fakeCfg() });
    const origins = new Map([["mcp.servers.fake.command", { scope: "project" }]]);
    const first = await build(settings, { origins, trusted: false, projectId: "p1" });
    const key = `p1:${computeServerConfigHash(fakeCfg() as never)}`;
    settings.mcp.approvedProjectServers[key] = true;
    await first.built.mcp.refresh();
    expect(first.built.registry.has("mcp__fake__echo")).toBe(false);
  });

  it("toolRisk may raise risk; a project server cannot lower it below R2", async () => {
    const userCfg = { ...fakeCfg(), toolRisk: { echo: "R0" } };
    const { built } = await build(settingsWith({ fake: userCfg }));
    expect(built.registry.get("mcp__fake__echo")?.contract.risk).toBe("R0");

    const projOrigins = new Map([["mcp.servers.fake.command", { scope: "project" }]]);
    const settings = settingsWith({ fake: userCfg });
    const cfgKey = `p2:${computeServerConfigHash(fakeCfg() as never)}`;
    settings.mcp.approvedProjectServers[cfgKey] = true;
    const proj = await build(settings, { origins: projOrigins, trusted: true, projectId: "p2" });
    expect(proj.built.registry.get("mcp__fake__echo")?.contract.risk).toBe("R2");
  });

  it("per-server permission deny registers nothing", async () => {
    const { built } = await build(settingsWith({ fake: { ...fakeCfg(), permission: "deny" } }));
    expect(built.registry.has("mcp__fake__echo")).toBe(false);
  });

  it("goes lazy above the threshold: only mcp_search_tools is advertised until searched", async () => {
    const { built } = await build(settingsWith({ fake: fakeCfg() }, { lazyThreshold: 2 }));
    const names = () => built.registry.toToolSpecs().map((s) => s.name);
    expect(names()).toContain("mcp_search_tools");
    expect(names()).not.toContain("mcp__fake__echo");
    expect(built.registry.has("mcp__fake__echo")).toBe(true);
    await built.registry.get("mcp_search_tools")?.execute({ query: "echo" }, ctx());
    expect(names()).toContain("mcp__fake__echo");
  });

  it("dispose stops the servers and unregisters nothing twice", async () => {
    const { built } = await build(settingsWith({ fake: fakeCfg() }));
    await built.dispose();
    await built.dispose();
  });
});
