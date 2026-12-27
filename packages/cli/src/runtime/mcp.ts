import * as path from "node:path";
import { defaultCredentialManager } from "@rylow/ai";
import type { RegisteredTool, ToolRegistry } from "@rylow/core";
import {
  computeServerConfigHash,
  FileMcpToolPinStore,
  McpManager,
  type McpServerConfig,
  type McpToolEntry,
  openBrowser,
  parseMcpToolName,
} from "@rylow/integrations";
import type { Settings } from "@rylow/protocol";
import { CredentialMcpOAuthStorage } from "./mcp-oauth-storage.js";
import { rylowHomeDir, updateUserSettings } from "./settings-io.js";

export type McpScope = "user" | "project" | "managed";

export interface McpServerStatus {
  name: string;
  scope: McpScope;
  type: string;
  /** connected: started and tools listed. failed: start error. unapproved: project server awaiting approval. */
  state: "connected" | "failed" | "unapproved" | "disabled";
  tools: number;
  error?: string | undefined;
}

export interface McpControllerOptions {
  registry: ToolRegistry;
  settings: Settings;
  workspaceRoot: string;
  projectId: string;
  /** Whether the user trusts this workspace (project servers never start otherwise). */
  workspaceTrusted: boolean;
  /** Layer each server came from (project/local layers are untrusted until approved). */
  scopeOf: (serverName: string) => McpScope;
  onWarning: (msg: string) => void;
  /** Per-server connect timeout; the plan caps startup at 10 s. */
  startTimeoutMs?: number | undefined;
  rylowHome?: string | undefined;
}

const SERVER_NAME_RE = /^[a-z0-9-]{1,32}$/;

function isServerConfig(v: unknown): v is McpServerConfig {
  if (typeof v !== "object" || v === null) return false;
  const c = v as Record<string, unknown>;
  if (c.type === "stdio") return typeof c.command === "string" && c.command.length > 0;
  if (c.type === "http") return typeof c.url === "string" && c.url.length > 0;
  return false;
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Owns the MCP manager for a session: starts configured servers, registers their
 * tools into the shared registry (through the same policy/approval path as
 * built-ins), and supports /mcp status and refresh.
 */
export class McpController {
  private manager: McpManager | undefined;
  private registered = new Set<string>();
  /** Tool names per server, so a changed server can swap its tools. */
  private byServer = new Map<string, Set<string>>();
  private lazy = false;
  private statuses: McpServerStatus[] = [];
  private starting: Promise<void> | undefined;

  constructor(private opts: McpControllerOptions) {}

  /** Swaps settings/trust/scope (after the user trusts the workspace); call refresh() to apply. */
  setContext(ctx: Pick<McpControllerOptions, "settings" | "workspaceTrusted" | "scopeOf">): void {
    this.opts = { ...this.opts, ...ctx };
  }

  status(): McpServerStatus[] {
    return this.statuses.map((s) => ({ ...s }));
  }

  /** Starts every enabled server (in parallel) and registers its tools. */
  start(): Promise<void> {
    this.starting ??= this.doStart();
    return this.starting;
  }

  /** Stops all servers, drops their tools and starts again from current settings. */
  async refresh(): Promise<void> {
    await this.stop();
    this.starting = undefined;
    await this.start();
  }

  async dispose(): Promise<void> {
    await this.stop();
  }

  /** Approves a project-scope server (stored per project + config hash in user settings). */
  async approve(name: string): Promise<{ ok: boolean; message: string }> {
    const cfg = this.opts.settings.mcp.servers[name];
    if (!cfg || !isServerConfig(cfg)) {
      return { ok: false, message: `MCP server '${name}' not found or invalid.` };
    }
    if (this.opts.scopeOf(name) !== "project") {
      return { ok: false, message: `MCP server '${name}' does not need approval.` };
    }
    const key = `${this.opts.projectId}:${computeServerConfigHash(cfg)}`;
    const res = await updateUserSettings(
      { mcp: { approvedProjectServers: { [key]: true } } },
      this.opts.rylowHome,
    );
    if (!res.ok) return { ok: false, message: `Could not save approval: ${res.error}` };
    this.opts.settings.mcp.approvedProjectServers[key] = true;
    return { ok: true, message: `Approved MCP server '${name}'. Run /mcp refresh to start it.` };
  }

  private async stop(): Promise<void> {
    for (const name of this.registered) this.opts.registry.unregister(name);
    this.registered.clear();
    this.byServer.clear();
    const mgr = this.manager;
    this.manager = undefined;
    this.statuses = [];
    await mgr?.stopAll().catch(() => {});
  }

  private async doStart(): Promise<void> {
    const { settings, registry } = this.opts;
    const mcp = settings.mcp;
    if (!mcp.enabled) return;

    const manager = new McpManager({
      maxOutputBytes: mcp.maxOutputBytes,
      lazyThreshold: mcp.lazyThreshold,
      projectId: this.opts.projectId,
      workspaceTrusted: this.opts.workspaceTrusted,
      approvedProjectServers: mcp.approvedProjectServers,
      defaultToolTimeoutMs: mcp.defaultTimeoutMs,
      // Tool hashes persist, so a tool that changes between runs is turned off and reported.
      pinStore: new FileMcpToolPinStore(
        path.join(this.opts.rylowHome ?? rylowHomeDir(), "mcp-tool-pins.json"),
      ),
      onNotice: (msg) => this.opts.onWarning(msg),
      oauthStorage: new CredentialMcpOAuthStorage(defaultCredentialManager),
      onAuthorizeUrl: (server, url) => {
        const opened = openBrowser(url);
        this.opts.onWarning(
          opened
            ? `Sign in to ${server} in your browser. If nothing opened, go to ${url}`
            : `Sign in to ${server}: open ${url}`,
        );
      },
      onToolsChanged: (server, tools) => this.syncServer(manager, server, tools),
    });
    this.manager = manager;

    const timeoutMs = this.opts.startTimeoutMs ?? mcp.startupTimeoutMs;
    const statuses: McpServerStatus[] = [];
    const started: string[] = [];

    this.lazy = false;
    for (const [name, raw] of Object.entries(mcp.servers)) {
      const scope = this.opts.scopeOf(name);
      const type = (raw as { type?: unknown }).type;
      const base = { name, scope, type: typeof type === "string" ? type : "unknown", tools: 0 };
      if ((raw as { enabled?: unknown }).enabled === false) {
        statuses.push({ ...base, state: "disabled" });
        continue;
      }
      if (!SERVER_NAME_RE.test(name) || !isServerConfig(raw)) {
        const why = SERVER_NAME_RE.test(name)
          ? "invalid configuration (needs type stdio+command or http+url)"
          : "invalid name (use 1-32 chars of a-z, 0-9, -)";
        this.opts.onWarning(`MCP server ${name} failed to start: ${why}`);
        statuses.push({ ...base, state: "failed", error: why });
        continue;
      }
      if (raw.permission === "deny") {
        statuses.push({ ...base, state: "disabled", error: "permission is deny" });
        continue;
      }
      try {
        // mcp.defaultTimeoutMs applies to every server that sets no timeout of its own.
        manager.addServer(
          name,
          { ...raw, timeoutMs: raw.timeoutMs ?? mcp.defaultTimeoutMs },
          { scope },
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg.startsWith("UNAPPROVED_PROJECT_SERVER")) {
          this.opts.onWarning(
            `MCP server ${name} comes from project settings and is not approved, so it was not started. Run /mcp approve ${name} to approve it.`,
          );
          statuses.push({ ...base, state: "unapproved", error: "awaiting approval" });
        } else {
          this.opts.onWarning(`MCP server ${name} failed to start: ${msg}`);
          statuses.push({ ...base, state: "failed", error: msg });
        }
        continue;
      }
      started.push(name);
      statuses.push({ ...base, state: "failed", error: "starting" });
    }

    // Start in parallel; one slow or broken server never blocks the others.
    // Servers that need a browser sign-in cannot be waited for; they connect when the user finishes.
    const isOauth = (name: string) =>
      (mcp.servers[name] as { auth?: { type?: string } } | undefined)?.auth?.type === "oauth";
    for (const name of started.filter(isOauth)) {
      const status = statuses.find((s) => s.name === name) as McpServerStatus;
      status.error = "waiting for sign-in";
      void (async () => {
        try {
          await withTimeout(
            manager.getServer(name)?.start() ?? Promise.reject(new Error("not registered")),
            5 * 60_000,
            `MCP server ${name} sign-in`,
          );
          if (this.manager !== manager) return;
          status.state = "connected";
          status.error = undefined;
          await manager.refreshServer(name);
        } catch (e) {
          status.state = "failed";
          status.error = e instanceof Error ? e.message : String(e);
          this.opts.onWarning(`MCP server ${name} failed to start: ${status.error}`);
        }
      })();
    }

    await Promise.all(
      started
        .filter((n) => !isOauth(n))
        .map(async (name) => {
          const status = statuses.find((s) => s.name === name) as McpServerStatus;
          const conn = manager.getServer(name);
          try {
            if (!conn) throw new Error("not registered");
            await withTimeout(conn.start(), timeoutMs, `MCP server ${name} startup`);
            status.state = "connected";
            status.error = undefined;
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            status.state = "failed";
            status.error = msg;
            this.opts.onWarning(`MCP server ${name} failed to start: ${msg}`);
            await manager.removeServer(name);
          }
        }),
    );

    const listed = await manager
      .listAllTools(
        undefined,
        started.filter((n) => !isOauth(n)),
      )
      .catch(() => []);
    const counts = new Map<string, number>();
    const lazy = listed.length > mcp.lazyThreshold;
    this.lazy = lazy;

    for (const entry of listed) {
      if (this.registerEntry(manager, entry)) {
        counts.set(entry.server, (counts.get(entry.server) ?? 0) + 1);
      }
    }

    // Read-only resource tools, only when some server is connected.
    if (statuses.some((s) => s.state === "connected")) {
      for (const contract of manager.getResourceContracts()) {
        const name = contract.name;
        registry.register({
          contract: contract as RegisteredTool["contract"],
          execute: (input, ctx) =>
            manager.executeTool(name, input as Record<string, unknown>, ctx.signal),
        });
        this.registered.add(name);
      }
    }

    if (lazy) {
      const meta = manager.getExposedContracts().find((c) => c.name === "mcp_search_tools");
      if (meta) {
        registry.register({
          contract: meta as RegisteredTool["contract"],
          execute: async (input, ctx) => {
            const res = await manager.executeTool(
              "mcp_search_tools",
              input as Record<string, unknown>,
              ctx.signal,
            );
            // Matched tools become advertised to the model from the next turn on.
            for (const found of this.matchedToolNames(res.data?.content)) registry.reveal(found);
            return res;
          },
        });
        this.registered.add("mcp_search_tools");
      }
    }

    for (const s of statuses) {
      if (s.state === "connected") s.tools = counts.get(s.name) ?? 0;
    }
    this.statuses = statuses;
  }

  /** Registers one MCP tool unless its permission is deny. Returns true when registered. */
  private registerEntry(manager: McpManager, entry: McpToolEntry): boolean {
    const { registry, settings } = this.opts;
    const cfg = settings.mcp.servers[entry.server] as McpServerConfig | undefined;
    const toolPerm = cfg?.toolPermissions?.[entry.toolDef.name] ?? cfg?.permission;
    if (toolPerm === "deny") return false;
    const name = entry.contract.name;
    registry.register({
      contract: entry.contract as RegisteredTool["contract"],
      execute: (input, ctx) =>
        manager.executeTool(name, input as Record<string, unknown>, ctx.signal),
    });
    this.registered.add(name);
    const set = this.byServer.get(entry.server) ?? new Set<string>();
    set.add(name);
    this.byServer.set(entry.server, set);
    if (this.lazy) registry.hide(name);
    return true;
  }

  /** A server's tool list changed: swap its tools for the fresh, vetted ones. */
  private syncServer(manager: McpManager, server: string, tools: McpToolEntry[]): void {
    if (this.manager !== manager) return;
    for (const name of this.byServer.get(server) ?? []) {
      this.opts.registry.unregister(name);
      this.registered.delete(name);
    }
    this.byServer.delete(server);
    let count = 0;
    for (const entry of tools) if (this.registerEntry(manager, entry)) count++;
    const status = this.statuses.find((s) => s.name === server);
    if (status) status.tools = count;
  }

  /** Accepts changed tools (all, or one server) and brings them back. */
  async approveChanges(server?: string): Promise<string> {
    const manager = this.manager;
    if (!manager) return "No tool servers are running.";
    const names = await manager.approveToolChanges(server);
    if (names.length === 0) return "No changed tools to approve.";
    const all = await manager.listAllTools(
      undefined,
      this.statuses.filter((s) => s.state === "connected").map((s) => s.name),
    );
    for (const s of new Set(all.map((e) => e.server))) {
      this.syncServer(
        manager,
        s,
        all.filter((e) => e.server === s),
      );
    }
    return `Approved ${names.length} changed tool${names.length === 1 ? "" : "s"}: ${names.join(", ")}.`;
  }

  /** Changed tools that are off until approved. */
  blockedTools(): Array<{ server: string; tool: string }> {
    return this.manager?.getBlockedTools() ?? [];
  }

  /** Prompts the connected servers offer (listed in /mcp, not run by the model). */
  async prompts(
    server?: string,
  ): Promise<Array<{ server: string; name: string; description?: string | undefined }>> {
    return (await this.manager?.listPrompts(server)) ?? [];
  }

  private matchedToolNames(content: string | undefined): string[] {
    if (!content) return [];
    try {
      const parsed = JSON.parse(content) as { results?: Array<{ name?: string }> };
      return (parsed.results ?? [])
        .map((r) => r.name)
        .filter((n): n is string => typeof n === "string" && parseMcpToolName(n) !== undefined);
    } catch {
      return [];
    }
  }
}

/** Scope a server came from, derived from settings origins (any project/local key wins). */
export function mcpScopeFromOrigins(
  origins: Map<string, { scope: string }> | undefined,
  name: string,
): McpScope {
  if (!origins) return "user";
  const prefix = `mcp.servers.${name}`;
  let managed = false;
  for (const [key, origin] of origins) {
    if (key !== prefix && !key.startsWith(`${prefix}.`)) continue;
    if (origin.scope === "project" || origin.scope === "local") return "project";
    if (origin.scope === "managed") managed = true;
  }
  return managed ? "managed" : "user";
}
