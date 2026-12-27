import { createHash } from "node:crypto";
import type { RiskLevel, ToolContract, ToolExecutionResult } from "@rylow/protocol";
import { defineToolContract } from "@rylow/protocol";
import { z } from "zod";
import {
  createBridgedMcpToolContract,
  executeBridgedMcpTool,
  formatMcpToolName,
  isToolAllowed,
  type McpBridgeOutput,
  mcpBridgeOutputSchema,
  parseMcpToolName,
  wrapMcpOutput,
} from "./bridge.js";
import { HttpMcpConnection } from "./http.js";
import { McpLazyExposureManager } from "./lazy.js";
import type { McpOAuthStorage } from "./oauth.js";
import { type McpToolPinStore, MemoryMcpToolPinStore } from "./pins.js";
import { StdioMcpConnection } from "./stdio.js";
import { computeToolDescriptionHash, isProjectServerApproved } from "./trust.js";
import type {
  McpConnection,
  McpConnectionState,
  McpPromptInfo,
  McpResourceInfo,
  McpServerConfig,
  McpServerType,
  McpToolDef,
} from "./types.js";

const RISK_ORDER: Record<RiskLevel, number> = { R0: 0, R1: 1, R2: 2, R3: 3 };

export interface McpToolEntry {
  server: string;
  contract: ToolContract<Record<string, unknown>, McpBridgeOutput>;
  toolDef: McpToolDef;
}

export interface McpManagerOptions {
  servers?: Record<string, McpServerConfig> | undefined;
  maxOutputBytes?: number | undefined;
  lazyThreshold?: number | undefined;
  projectId?: string | undefined;
  workspaceTrusted?: boolean | undefined;
  approvedProjectServers?: Record<string, boolean> | undefined;
  onApproveServer?: (server: string, config: McpServerConfig) => Promise<boolean> | boolean;
  onInputRequired?: (
    server: string,
    requests: unknown[],
  ) => Promise<unknown[] | Record<string, unknown>> | unknown[] | Record<string, unknown>;
  oauthStorage?: McpOAuthStorage | undefined;
  onAuthorizeUrl?: ((server: string, url: string) => void) | undefined;
  /** Where tool hashes are kept between runs (default: memory only). */
  pinStore?: McpToolPinStore | undefined;
  /** Short plain-words messages for the user (for example a changed tool). */
  onNotice?: ((message: string) => void) | undefined;
  /** A server said its tool list changed; `tools` is the fresh, vetted list. */
  onToolsChanged?: ((server: string, tools: McpToolEntry[]) => void) | undefined;
  /** Per-call tool timeout when a server sets none (ms, default 120000). */
  defaultToolTimeoutMs?: number | undefined;
  /** Hard cap for listing one server's tools (ms, default 20000). */
  discoveryTimeoutMs?: number | undefined;
}

interface BlockedTool {
  server: string;
  tool: string;
  bridgedName: string;
  hash: string;
}

function shortHash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 6);
}

function withDeadline<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)),
      ms,
    );
  });
  return Promise.race([p, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export class McpManager {
  private _connections = new Map<string, McpConnection>();
  private _configs = new Map<string, McpServerConfig>();
  private _serverScopes = new Map<string, "user" | "project" | "managed">();
  private _cachedTools = new Map<string, McpToolEntry>();
  private _pinStore: McpToolPinStore;
  private _pins: Record<string, string> | undefined;
  private _blocked = new Map<string, BlockedTool>();
  private _noticed = new Set<string>();
  private _notices: string[] = [];
  private _nameOwners = new Map<string, string>();
  private _discovered = new Set<string>();
  private _discovering = new Map<string, Promise<McpToolEntry[]>>();
  private _errors = new Map<string, string>();
  private _lazyManager: McpLazyExposureManager;
  private _options: McpManagerOptions;
  readonly maxOutputBytes: number;

  constructor(options: McpManagerOptions = {}) {
    this._options = options;
    this._pinStore = options.pinStore ?? new MemoryMcpToolPinStore();
    this.maxOutputBytes = options.maxOutputBytes ?? 100000;
    this._lazyManager = new McpLazyExposureManager({
      lazyThreshold: options.lazyThreshold ?? 20,
    });
    if (options.servers) {
      for (const [name, config] of Object.entries(options.servers)) {
        this.addServer(name, config);
      }
    }
  }

  addServer(
    name: string,
    config: McpServerConfig,
    options: { scope?: "user" | "project" | "managed" | undefined } = {},
  ): McpConnection {
    if (this._connections.has(name)) {
      throw new Error(`MCP server '${name}' is already registered`);
    }

    const scope = options.scope ?? "user";

    // A repo must not be able to pick any host variable as a bearer token.
    if (
      scope === "project" &&
      config.type === "http" &&
      config.auth?.tokenEnv &&
      !/^MCP_[A-Z0-9_]+$/.test(config.auth.tokenEnv)
    ) {
      throw new Error(
        `PROJECT_TOKEN_ENV_FORBIDDEN: Project MCP server '${name}' may only read its token from a variable named MCP_*.`,
      );
    }

    // Project-layer server trust check per MCP.md §5.1:
    // "Project-layer servers (from a cloned repo) are never started until
    //  the workspace is trusted and the user approves that specific server."
    if (scope === "project") {
      // Fail closed: trust and a real project id must both be given.
      const workspaceTrusted = this._options.workspaceTrusted === true;
      const projectId = this._options.projectId;
      const approved =
        workspaceTrusted &&
        projectId !== undefined &&
        projectId !== "" &&
        isProjectServerApproved(projectId, config, this._options.approvedProjectServers);

      if (!approved) {
        throw new Error(
          `UNAPPROVED_PROJECT_SERVER: Project MCP server '${name}' cannot start without workspace trust and user approval.`,
        );
      }
    }

    let conn: McpConnection;
    if (config.type === "stdio") {
      conn = new StdioMcpConnection(name, config, {
        defaultToolTimeoutMs: this._options.defaultToolTimeoutMs,
      });
    } else if (config.type === "http") {
      const inputHandler = this._options.onInputRequired;
      const authUrlHandler = this._options.onAuthorizeUrl;
      conn = new HttpMcpConnection(name, config, {
        ...(inputHandler ? { onInputRequired: (reqs) => inputHandler(name, reqs) } : {}),
        ...(this._options.oauthStorage ? { oauthStorage: this._options.oauthStorage } : {}),
        ...(authUrlHandler ? { onAuthorizeUrl: (url) => authUrlHandler(name, url) } : {}),
        defaultToolTimeoutMs: this._options.defaultToolTimeoutMs,
      });
    } else {
      throw new Error(
        `Unsupported MCP server transport type: ${(config as { type: string }).type}`,
      );
    }

    conn.onToolsChanged = () => {
      void this.refreshServer(name);
    };
    this._connections.set(name, conn);
    this._configs.set(name, config);
    this._serverScopes.set(name, scope);
    return conn;
  }

  async removeServer(name: string): Promise<boolean> {
    const conn = this._connections.get(name);
    if (!conn) return false;

    await conn.stop().catch(() => {});
    this._connections.delete(name);
    this._configs.delete(name);
    this._serverScopes.delete(name);
    this._forgetServerTools(name);
    this._discovered.delete(name);
    this._errors.delete(name);
    return true;
  }

  getServer(name: string): McpConnection | undefined {
    return this._connections.get(name);
  }

  getServerConfig(name: string): McpServerConfig | undefined {
    return this._configs.get(name);
  }

  listServers(): Array<{
    name: string;
    state: McpConnectionState;
    type: McpServerType;
    error?: string | undefined;
  }> {
    const list: Array<{
      name: string;
      state: McpConnectionState;
      type: McpServerType;
      error?: string | undefined;
    }> = [];

    for (const [name, conn] of this._connections.entries()) {
      const config = this._configs.get(name);
      list.push({
        name,
        state: conn.state,
        type: config?.type ?? "stdio",
        error: this._errors.get(name) ?? conn.lastError,
      });
    }

    return list;
  }

  /**
   * Discovers and bridges all allowed tools across registered servers.
   * Servers are listed in parallel, so one slow or broken server never blocks the rest.
   * A failure is kept per server (see listServers) and sent to onNotice.
   */
  async listAllTools(signal?: AbortSignal, only?: string[]): Promise<McpToolEntry[]> {
    const names = [...this._connections.keys()].filter((n) => !only || only.includes(n));
    const lists = await Promise.all(names.map((name) => this._discoverServer(name, signal)));
    return lists.flat();
  }

  /** Lists one server's tools (shared when already running); never throws. */
  private _discoverServer(name: string, signal?: AbortSignal): Promise<McpToolEntry[]> {
    const running = this._discovering.get(name);
    if (running) return running;
    const p = this._doDiscover(name, signal)
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this._errors.set(name, msg);
        this._notice(`MCP server ${name} could not list its tools: ${msg}`);
        return [] as McpToolEntry[];
      })
      .finally(() => {
        this._discovering.delete(name);
      });
    this._discovering.set(name, p);
    return p;
  }

  private async _doDiscover(name: string, signal?: AbortSignal): Promise<McpToolEntry[]> {
    const conn = this._connections.get(name);
    if (!conn) return [];
    const config = this._configs.get(name);
    const ms = this._options.discoveryTimeoutMs ?? 20000;
    const tools = await withDeadline(
      conn.listTools(signal),
      ms,
      `Listing tools on MCP server ${name}`,
    );
    // The server was removed while the list was in flight: do not bring its tools back.
    if (this._connections.get(name) !== conn) return [];
    this._errors.delete(name);

    const pins = await this._loadPins();
    let dirty = false;
    this._forgetServerTools(name);
    const entries: McpToolEntry[] = [];

    for (const tool of tools) {
      if (!isToolAllowed(tool.name, config?.tools)) continue;
      const key = `${name}/${tool.name}`;
      const bridgedName = this._claimName(name, tool.name);
      const hash = computeToolDescriptionHash(tool);
      const pinned = pins[key];

      if (pinned === undefined) {
        // First time this tool is seen: remember it.
        pins[key] = hash;
        dirty = true;
      } else if (pinned !== hash) {
        // Rug pull defense (MCP.md §5.4): description, schema or hints changed.
        this._blocked.set(bridgedName, { server: name, tool: tool.name, bridgedName, hash });
        const noticeKey = `${key}@${hash}`;
        if (!this._noticed.has(noticeKey)) {
          this._noticed.add(noticeKey);
          this._notice(
            `MCP tool ${tool.name} on ${name} changed since you last used it, so it is off. Run /mcp approve-changes to turn it on.`,
          );
        }
        continue;
      }

      const contract = createBridgedMcpToolContract({
        risk: this.resolveToolRisk(name, tool.name, config),
        serverName: name,
        toolDef: tool,
        connection: conn,
        config: config?.type === "stdio" ? config : undefined,
        maxOutputBytes: this.maxOutputBytes,
        bridgedName,
      });
      const entry: McpToolEntry = { server: name, contract, toolDef: tool };
      this._cachedTools.set(contract.name, entry);
      this._lazyManager.registerTool({
        server: name,
        toolDef: tool,
        connection: conn,
        contract,
      });
      entries.push(entry);
    }

    if (dirty) await this._pinStore.save(pins).catch(() => {});
    this._discovered.add(name);
    return entries;
  }

  /** A server announced a new tool list: list again (with the rug pull check) and tell the owner. */
  async refreshServer(name: string): Promise<void> {
    if (!this._connections.has(name)) return;
    const tools = await this._discoverServer(name);
    this._options.onToolsChanged?.(name, tools);
  }

  /** Picks the bridged name; a name already used by another tool gets a short hash suffix. */
  private _claimName(server: string, tool: string): string {
    const key = `${server}/${tool}`;
    let name = formatMcpToolName(server, tool);
    const owner = this._nameOwners.get(name);
    if (owner !== undefined && owner !== key) {
      const suffix = `_${shortHash(key)}`;
      const room = Math.max(1, 64 - suffix.length);
      name = `${name.slice(0, room)}${suffix}`;
    }
    this._nameOwners.set(name, key);
    return name;
  }

  private _forgetServerTools(server: string): void {
    for (const [name, entry] of this._cachedTools) {
      if (entry.server === server) this._cachedTools.delete(name);
    }
    for (const [name, b] of this._blocked) {
      if (b.server === server) this._blocked.delete(name);
    }
    for (const [name, key] of this._nameOwners) {
      if (key.startsWith(`${server}/`)) this._nameOwners.delete(name);
    }
    this._lazyManager.removeServer(server);
  }

  private async _loadPins(): Promise<Record<string, string>> {
    this._pins ??= await this._pinStore.load().catch(() => ({}));
    return this._pins;
  }

  private _notice(message: string): void {
    this._notices.push(message);
    if (this._notices.length > 50) this._notices.shift();
    this._options.onNotice?.(message);
  }

  /** Messages for the user, oldest first (changed tools, failed servers). */
  getNotices(): string[] {
    return [...this._notices];
  }

  /** Tools turned off because their description or schema changed. */
  getBlockedTools(): Array<{ server: string; tool: string; name: string }> {
    return [...this._blocked.values()].map((b) => ({
      server: b.server,
      tool: b.tool,
      name: b.bridgedName,
    }));
  }

  /**
   * Accepts the new version of changed tools (all, or one server's) and saves it.
   * Call listAllTools() again afterwards to bring the tools back.
   */
  async approveToolChanges(server?: string): Promise<string[]> {
    const pins = await this._loadPins();
    const approved: string[] = [];
    for (const b of [...this._blocked.values()]) {
      if (server !== undefined && b.server !== server) continue;
      pins[`${b.server}/${b.tool}`] = b.hash;
      this._blocked.delete(b.bridgedName);
      approved.push(b.bridgedName);
    }
    if (approved.length > 0) await this._pinStore.save(pins);
    return approved;
  }

  /**
   * Returns exposed tool contracts respecting lazy exposure threshold.
   */
  getExposedContracts(): Array<ToolContract<Record<string, unknown>, unknown>> {
    return this._lazyManager.getExposedContracts();
  }

  /**
   * Executes a bridged tool call 'mcp__<server>__<tool>' or 'mcp_search_tools'.
   * Only tools from the vetted listing run: unknown, denied and changed tools are refused.
   */
  async executeTool(
    bridgedName: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ToolExecutionResult<McpBridgeOutput>> {
    if (bridgedName === "mcp_resource_list" || bridgedName === "mcp_resource_read") {
      return this._executeResourceTool(bridgedName, input, signal);
    }
    if (bridgedName === "mcp_search_tools") {
      const q = typeof input.query === "string" ? input.query : "";
      const s = typeof input.server === "string" ? input.server : undefined;
      const results = this._lazyManager.searchTools(q, s);
      return {
        ok: true,
        data: {
          content: JSON.stringify({ results }, null, 2),
          isError: false,
        },
      };
    }
    const parsed = parseMcpToolName(bridgedName);
    if (!parsed) {
      return {
        ok: false,
        error: `Invalid MCP tool name: '${bridgedName}'`,
        code: "TOOL_NOT_FOUND",
      };
    }

    const { server } = parsed;
    const conn = this._connections.get(server);
    if (!conn) {
      return {
        ok: false,
        error: `MCP server '${server}' is not registered`,
        code: "TOOL_NOT_FOUND",
      };
    }

    // A call before any listing goes through the same vetting.
    if (!this._discovered.has(server)) await this._discoverServer(server, signal);

    const blocked = this._blocked.get(bridgedName);
    if (blocked) {
      return {
        ok: false,
        error: `POLICY_DENIED: MCP tool '${blocked.tool}' on '${server}' changed since you approved it. Re-approve it first.`,
        code: "POLICY_DENIED",
      };
    }

    const cached = this._cachedTools.get(bridgedName);
    if (!cached) {
      // Tools hidden by allow/deny rules were never cached; say why.
      if (!isToolAllowed(parsed.tool, this._configs.get(server)?.tools)) {
        return {
          ok: false,
          error: `POLICY_DENIED: MCP tool '${parsed.tool}' from server '${server}' is denied by configuration`,
          code: "POLICY_DENIED",
        };
      }
      return {
        ok: false,
        error: `MCP tool '${bridgedName}' is not offered by server '${server}'`,
        code: "TOOL_NOT_FOUND",
      };
    }

    // Check the server's own tool name, not the sanitized one.
    const config = this._configs.get(server);
    if (!isToolAllowed(cached.toolDef.name, config?.tools)) {
      return {
        ok: false,
        error: `POLICY_DENIED: MCP tool '${cached.toolDef.name}' from server '${server}' is denied by configuration`,
        code: "POLICY_DENIED",
      };
    }

    return executeBridgedMcpTool(
      {
        serverName: server,
        toolDef: cached.toolDef,
        connection: conn,
        config: config?.type === "stdio" ? config : undefined,
        maxOutputBytes: this.maxOutputBytes,
      },
      input,
      signal,
    );
  }

  /** Read-only contracts for MCP resources (R0; output is wrapped as untrusted and capped). */
  getResourceContracts(): Array<ToolContract<Record<string, unknown>, McpBridgeOutput>> {
    const input = z.record(z.string(), z.unknown());
    return [
      defineToolContract({
        name: "mcp_resource_list",
        description:
          "List read-only resources (files, records, docs) that connected MCP servers offer. Optional: server name.",
        inputSchema: input,
        jsonSchema: {
          type: "object",
          properties: { server: { type: "string", description: "Only this server" } },
        },
        outputSchema: mcpBridgeOutputSchema,
        risk: "R0",
        concurrencySafe: true,
      }),
      defineToolContract({
        name: "mcp_resource_read",
        description: "Read one MCP resource by server name and uri (from mcp_resource_list).",
        inputSchema: input,
        jsonSchema: {
          type: "object",
          properties: { server: { type: "string" }, uri: { type: "string" } },
          required: ["server", "uri"],
        },
        outputSchema: mcpBridgeOutputSchema,
        risk: "R0",
        concurrencySafe: true,
      }),
    ];
  }

  private async _executeResourceTool(
    name: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ToolExecutionResult<McpBridgeOutput>> {
    const fail = (error: string, code: string): ToolExecutionResult<McpBridgeOutput> => ({
      ok: false,
      error,
      code,
    });
    const wanted = typeof input.server === "string" ? input.server : undefined;
    try {
      if (name === "mcp_resource_read") {
        const uri = typeof input.uri === "string" ? input.uri : "";
        const conn = wanted ? this._connections.get(wanted) : undefined;
        if (!wanted || !conn)
          return fail("Name a connected MCP server in 'server'.", "TOOL_NOT_FOUND");
        if (!uri) return fail("Give the resource 'uri'.", "INVALID_ARGS");
        if (!conn.readResource)
          return fail(`Server '${wanted}' has no resources.`, "TOOL_NOT_FOUND");
        const parts = await conn.readResource(uri, signal);
        const text = parts
          .map((p) => (p.binary ? `[Binary resource ${p.mimeType ?? ""} not shown]` : p.text))
          .join(String.fromCharCode(10));
        const content = wrapMcpOutput(wanted, `resource ${uri}`, text, this.maxOutputBytes);
        return { ok: true, data: { content, isError: false } };
      }
      const targets = [...this._connections.entries()].filter(([n]) => !wanted || n === wanted);
      const lines: string[] = [];
      const settled = await Promise.allSettled(
        targets.map(async ([n, c]) => ({ n, list: (await c.listResources?.(signal)) ?? [] })),
      );
      for (const s of settled) {
        if (s.status !== "fulfilled") continue;
        for (const r of s.value.list as McpResourceInfo[]) {
          lines.push(
            `${s.value.n} ${r.uri}${r.name ? ` (${r.name})` : ""}${r.description ? `: ${r.description}` : ""}`,
          );
        }
      }
      const body = lines.length > 0 ? lines.join(String.fromCharCode(10)) : "No resources.";
      return {
        ok: true,
        data: {
          content: wrapMcpOutput("mcp", "resources", body, this.maxOutputBytes),
          isError: false,
        },
      };
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err), "TOOL_ERROR");
    }
  }

  /** Prompts the servers offer, for display in /mcp (they are not run by the model). */
  async listPrompts(
    server?: string,
    signal?: AbortSignal,
  ): Promise<Array<McpPromptInfo & { server: string }>> {
    const out: Array<McpPromptInfo & { server: string }> = [];
    for (const [n, c] of this._connections) {
      if (server && n !== server) continue;
      const list = await c.listPrompts?.(signal).catch(() => []);
      for (const p of list ?? []) out.push({ ...p, server: n });
    }
    return out;
  }

  /**
   * R2 by default. A toolRisk override from the user or managed layer may lower
   * or raise it; a project-scope server can only raise it, never go below R2.
   */
  private resolveToolRisk(
    server: string,
    tool: string,
    config: McpServerConfig | undefined,
  ): RiskLevel {
    const override = config?.toolRisk?.[tool];
    if (!override) return "R2";
    if (this._serverScopes.get(server) === "project" && RISK_ORDER[override] < RISK_ORDER.R2) {
      return "R2";
    }
    return override;
  }

  async stopAll(): Promise<void> {
    for (const conn of this._connections.values()) {
      await conn.stop().catch(() => {});
    }
    this._cachedTools.clear();
    this._discovered.clear();
  }
}
