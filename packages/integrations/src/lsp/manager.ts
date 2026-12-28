import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ToolContract } from "@rylow/protocol";
import { fileUriToPath, type LspClient } from "./client.js";
import { createSpawnClientFn } from "./spawn.js";
import {
  type LspDefinitionInput,
  type LspDefinitionOutput,
  type LspDiagnosticsInput,
  type LspDiagnosticsOutput,
  type LspDocumentSymbol,
  type LspLocationItem,
  type LspReferencesInput,
  type LspReferencesOutput,
  type LspServerConfig,
  type LspSymbolItem,
  type LspSymbolsInput,
  type LspSymbolsOutput,
  type LspWorkspaceSymbol,
  type LspWorkspaceSymbolsInput,
  type LspWorkspaceSymbolsOutput,
  lspDefinitionInputSchema,
  lspDefinitionOutputSchema,
  lspDiagnosticsInputSchema,
  lspDiagnosticsOutputSchema,
  lspReferencesInputSchema,
  lspReferencesOutputSchema,
  lspSymbolsInputSchema,
  lspSymbolsOutputSchema,
  lspWorkspaceSymbolsInputSchema,
  lspWorkspaceSymbolsOutputSchema,
  SYMBOL_KIND_NAMES,
} from "./types.js";

export interface LspSettingsConfig {
  enabled?: boolean;
  servers?: Record<string, LspServerConfig>;
  diagnosticsAfterEdit?: boolean;
  diagnosticsWaitMs?: number;
  maxDiagnosticsPerFile?: number;
  idleShutdownMs?: number;
}

export interface LspManagerOptions {
  workspaceRoot: string;
  settings?: LspSettingsConfig | undefined;
  spawnClientFn?: (
    serverName: string,
    config: LspServerConfig,
    workspaceRoot: string,
  ) => Promise<LspClient | null>;
}

export class LspManager {
  readonly workspaceRoot: string;
  private readonly settings: Required<LspSettingsConfig>;
  private readonly clients = new Map<string, LspClient>();
  private readonly pending = new Map<string, Promise<LspClient | null>>();
  /** serverName -> why it cannot be used (not installed, failed to initialize). */
  private readonly unavailable = new Map<string, string>();
  private readonly idleTimers = new Map<string, NodeJS.Timeout>();
  private readonly spawnClientFn: (
    serverName: string,
    config: LspServerConfig,
    workspaceRoot: string,
  ) => Promise<LspClient | null>;

  constructor(options: LspManagerOptions) {
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    this.settings = {
      enabled: options.settings?.enabled ?? true,
      servers: options.settings?.servers ?? {
        typescript: {
          command: ["typescript-language-server", "--stdio"],
          extensions: [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"],
          rootMarkers: ["tsconfig.json", "package.json"],
        },
        python: {
          command: ["pyright-langserver", "--stdio"],
          extensions: [".py"],
          rootMarkers: ["pyproject.toml", "setup.py"],
        },
        go: {
          command: ["gopls"],
          extensions: [".go"],
          rootMarkers: ["go.mod"],
        },
        rust: {
          command: ["rust-analyzer"],
          extensions: [".rs"],
          rootMarkers: ["Cargo.toml"],
        },
      },
      diagnosticsAfterEdit: options.settings?.diagnosticsAfterEdit ?? true,
      diagnosticsWaitMs: options.settings?.diagnosticsWaitMs ?? 1500,
      maxDiagnosticsPerFile: options.settings?.maxDiagnosticsPerFile ?? 20,
      idleShutdownMs: options.settings?.idleShutdownMs ?? 600000,
    };

    this.spawnClientFn =
      options.spawnClientFn ??
      createSpawnClientFn({
        onNotInstalled: (serverName, command) => {
          this.unavailable.set(serverName, `language server '${command}' is not installed`);
        },
      });
  }

  /** True when some configured server's command is available (`isAvailable` checks one). */
  hasAvailableServer(isAvailable: (command: string) => boolean): boolean {
    return Object.values(this.settings.servers).some((c) => {
      const command = c.command[0];
      return command !== undefined && isAvailable(command);
    });
  }

  registerClient(serverName: string, client: LspClient): void {
    this.clients.set(serverName, client);
    this.dropWhenDead(serverName, client);
  }

  /** A server that exits on its own is forgotten, so the next call starts a fresh one. */
  private dropWhenDead(serverName: string, client: LspClient): void {
    client.onDead = () => {
      if (this.clients.get(serverName) === client) this.clients.delete(serverName);
      clearTimeout(this.idleTimers.get(serverName));
      this.idleTimers.delete(serverName);
      // Its pipes are gone but the process may not be: make sure it is stopped.
      void client.shutdown().catch(() => {});
    };
  }

  /** Why no language server is available for this file type, if known. */
  unavailableReason(filePath: string): string | undefined {
    const ext = path.extname(filePath).toLowerCase();
    for (const [serverName, config] of Object.entries(this.settings.servers)) {
      if (config.extensions.includes(ext)) return this.unavailable.get(serverName);
    }
    return undefined;
  }

  /** True when a server for this file type is configured, whether or not it is running. */
  hasServerFor(filePath: string): boolean {
    if (!this.settings.enabled) return false;
    const ext = path.extname(filePath).toLowerCase();
    return Object.values(this.settings.servers).some((c) => c.extensions.includes(ext));
  }

  /** Clients that are currently running (for status display). */
  runningServers(): string[] {
    return [...this.clients.keys()];
  }

  /**
   * The folder a server should treat as its project: the nearest parent of the file (up to the
   * workspace) that holds one of the server's root markers, else the workspace itself.
   */
  private async rootFor(config: LspServerConfig, filePath: string): Promise<string> {
    if (config.rootMarkers.length === 0) return this.workspaceRoot;
    let dir = path.dirname(path.resolve(this.workspaceRoot, filePath));
    for (let i = 0; i < 20; i++) {
      const rel = path.relative(this.workspaceRoot, dir);
      if (rel.startsWith("..") || path.isAbsolute(rel)) break;
      for (const marker of config.rootMarkers) {
        if (
          await fs.access(path.join(dir, marker)).then(
            () => true,
            () => false,
          )
        )
          return dir;
      }
      if (dir === this.workspaceRoot) break;
      dir = path.dirname(dir);
    }
    return this.workspaceRoot;
  }

  /** Stops a server that nobody asked anything for idleShutdownMs. The next call restarts it. */
  private touch(key: string, client: LspClient): void {
    const ms = this.settings.idleShutdownMs;
    if (!ms || ms <= 0) return;
    clearTimeout(this.idleTimers.get(key));
    const timer = setTimeout(() => {
      this.idleTimers.delete(key);
      if (this.clients.get(key) !== client) return;
      this.clients.delete(key);
      void client.shutdown().catch(() => {});
    }, ms);
    timer.unref();
    this.idleTimers.set(key, timer);
  }

  async getClientForFile(
    filePath: string,
  ): Promise<{ client: LspClient; serverName: string } | null> {
    if (!this.settings.enabled) return null;

    const ext = path.extname(filePath).toLowerCase();
    for (const [serverName, config] of Object.entries(this.settings.servers)) {
      if (!config.extensions.includes(ext)) continue;
      const root = await this.rootFor(config, filePath);
      // One server per project folder (a monorepo can have several).
      const key = root === this.workspaceRoot ? serverName : `${serverName}@${root}`;
      let client = this.clients.get(key);
      if (!client && !this.unavailable.has(serverName)) {
        // Servers start lazily, once, even when several calls race.
        let starting = this.pending.get(key);
        if (!starting) {
          starting = this.startClient(serverName, config, root, key).finally(() => {
            this.pending.delete(key);
          });
          this.pending.set(key, starting);
        }
        client = (await starting) ?? undefined;
      }
      if (client) {
        this.touch(key, client);
        return { client, serverName };
      }
    }
    return null;
  }

  private async startClient(
    serverName: string,
    config: LspServerConfig,
    root: string,
    key: string,
  ): Promise<LspClient | null> {
    let created: LspClient | null = null;
    try {
      created = await this.spawnClientFn(serverName, config, root);
      if (!created) {
        if (!this.unavailable.has(serverName)) {
          this.unavailable.set(
            serverName,
            `language server '${config.command[0]}' is not available`,
          );
        }
        return null;
      }
      await created.initialize();
      this.clients.set(key, created);
      this.dropWhenDead(key, created);
      return created;
    } catch (err) {
      await created?.shutdown().catch(() => {});
      this.unavailable.set(
        serverName,
        `language server '${config.command[0]}' failed to start: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /** Resolves a model-supplied path inside the workspace; throws if it escapes it. */
  private async resolveWorkspacePath(input: string): Promise<string> {
    const abs = path.resolve(this.workspaceRoot, input);
    const root = await fs.realpath(this.workspaceRoot).catch(() => this.workspaceRoot);
    const real = await fs.realpath(abs).catch(() => abs);
    const rel = path.relative(root, real);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`Path '${input}' resolves outside the workspace`);
    }
    return abs;
  }

  private static languageId(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    const map: Record<string, string> = {
      ".ts": "typescript",
      ".tsx": "typescriptreact",
      ".js": "javascript",
      ".jsx": "javascriptreact",
      ".mjs": "javascript",
      ".cjs": "javascript",
      ".py": "python",
      ".go": "go",
      ".rs": "rust",
    };
    return map[ext] ?? ext.replace(/^\./, "");
  }

  /**
   * Sends the file's current disk content to the server. Returns false if the file cannot be
   * read. The client forgets old diagnostics itself when the text really changed.
   */
  private async syncFromDisk(client: LspClient, filePath: string): Promise<boolean> {
    try {
      const text = await fs.readFile(filePath, "utf8");
      client.syncDocument(filePath, text, LspManager.languageId(filePath));
      return true;
    } catch {
      return false;
    }
  }

  private noServerMessage(filePath: string): string {
    const reason = this.unavailableReason(filePath);
    return reason
      ? `No language server for '${filePath}': ${reason}.`
      : `No active language server found for '${filePath}'.`;
  }

  /**
   * Waits for diagnostics after an edit and returns a compact diagnostic report.
   * Normative reference: docs/blueprint/integrations/ACP_AND_LSP.md §B2
   */
  async formatDiagnosticsAfterEdit(
    changedFiles: string[],
    waitMs?: number,
    opts: { errorsOnly?: boolean; maxTotal?: number; signal?: AbortSignal } = {},
  ): Promise<string | null> {
    if (!this.settings.enabled || !this.settings.diagnosticsAfterEdit) {
      return null;
    }

    const effectiveWaitMs = waitMs ?? this.settings.diagnosticsWaitMs;
    const reports: string[] = [];

    for (const file of changedFiles) {
      if (opts.signal?.aborted) break;
      const match = await this.getClientForFile(file);
      if (!match) continue;

      const { client, serverName } = match;
      // Show the server the edited content, and drop diagnostics from before the edit.
      const abs = path.resolve(this.workspaceRoot, file);
      await this.syncFromDisk(client, abs);
      const all = await client.waitForDiagnostics(abs, effectiveWaitMs, opts.signal);
      const diags = opts.errorsOnly ? all.filter((d) => (d.severity ?? 1) === 1) : all;
      if (diags.length === 0) continue;

      // Sort: errors (severity 1) before warnings (severity 2)
      const sorted = [...diags].sort((a, b) => (a.severity ?? 1) - (b.severity ?? 1));
      const capped = sorted.slice(0, this.settings.maxDiagnosticsPerFile);

      const relPath = path.relative(this.workspaceRoot, path.resolve(file));
      for (const d of capped) {
        const severityStr = d.severity === 1 ? "error" : d.severity === 2 ? "warning" : "info";
        const codeStr = d.code ? ` ${d.code}` : "";
        const line = d.range.start.line + 1;
        const col = d.range.start.character + 1;
        reports.push(
          `diagnostics (${serverName}): ${relPath}:${line}:${col} ${severityStr}${codeStr} ${d.message.trim()}`,
        );
      }
    }

    if (reports.length === 0) return null;
    return (opts.maxTotal ? reports.slice(0, opts.maxTotal) : reports).join("\n");
  }

  private flattenSymbols(symbols: LspDocumentSymbol[]): LspSymbolItem[] {
    const result: LspSymbolItem[] = [];

    function traverse(syms: LspDocumentSymbol[]) {
      for (const s of syms) {
        const kindName = SYMBOL_KIND_NAMES[s.kind] ?? `kind-${s.kind}`;
        // Servers may answer with flat SymbolInformation (range under location).
        const range =
          s.range ?? (s as { location?: { range?: LspDocumentSymbol["range"] } }).location?.range;
        result.push({
          name: s.name,
          kind: kindName,
          line: (range?.start.line ?? 0) + 1,
          character: (range?.start.character ?? 0) + 1,
          ...(s.detail ? { detail: s.detail } : {}),
        });
        if (s.children && s.children.length > 0) {
          traverse(s.children);
        }
      }
    }

    traverse(symbols);
    return result;
  }

  createTools(): {
    lsp_diagnostics: {
      contract: ToolContract<LspDiagnosticsInput, LspDiagnosticsOutput>;
      execute: (input: LspDiagnosticsInput, signal?: AbortSignal) => Promise<LspDiagnosticsOutput>;
    };
    lsp_symbols: {
      contract: ToolContract<LspSymbolsInput, LspSymbolsOutput>;
      execute: (input: LspSymbolsInput, signal?: AbortSignal) => Promise<LspSymbolsOutput>;
    };
    lsp_definition: {
      contract: ToolContract<LspDefinitionInput, LspDefinitionOutput>;
      execute: (input: LspDefinitionInput, signal?: AbortSignal) => Promise<LspDefinitionOutput>;
    };
    lsp_references: {
      contract: ToolContract<LspReferencesInput, LspReferencesOutput>;
      execute: (input: LspReferencesInput, signal?: AbortSignal) => Promise<LspReferencesOutput>;
    };
    lsp_workspace_symbols: {
      contract: ToolContract<LspWorkspaceSymbolsInput, LspWorkspaceSymbolsOutput>;
      execute: (
        input: LspWorkspaceSymbolsInput,
        signal?: AbortSignal,
      ) => Promise<LspWorkspaceSymbolsOutput>;
    };
  } {
    return {
      lsp_diagnostics: {
        contract: {
          name: "lsp_diagnostics",
          description:
            "Get compiler/linter diagnostics (errors and warnings) for a source file from its language server.",
          risk: "R0",
          concurrencySafe: true,
          inputSchema: lspDiagnosticsInputSchema,
          outputSchema: lspDiagnosticsOutputSchema,
        },
        execute: async (
          input: LspDiagnosticsInput,
          signal?: AbortSignal,
        ): Promise<LspDiagnosticsOutput> => {
          const abs = await this.resolveWorkspacePath(input.path);
          const match = await this.getClientForFile(abs);
          if (!match) {
            return {
              path: input.path,
              diagnostics: [],
              total: 0,
              content: this.noServerMessage(input.path),
            };
          }
          await this.syncFromDisk(match.client, abs);
          const raw = await match.client.waitForDiagnostics(
            abs,
            this.settings.diagnosticsWaitMs,
            signal,
          );
          const sorted = [...raw].sort((a, b) => (a.severity ?? 1) - (b.severity ?? 1));
          const diagnostics = sorted.slice(0, this.settings.maxDiagnosticsPerFile).map((d) => ({
            line: d.range.start.line + 1,
            column: d.range.start.character + 1,
            severity: d.severity === 1 ? "error" : d.severity === 2 ? "warning" : "info",
            ...(d.code !== undefined ? { code: String(d.code) } : {}),
            message: d.message.trim(),
          }));
          const lines = diagnostics.map(
            (d) =>
              `${input.path}:${d.line}:${d.column} ${d.severity}${d.code ? ` ${d.code}` : ""} ${d.message}`,
          );
          return {
            path: input.path,
            diagnostics,
            total: sorted.length,
            content: lines.length > 0 ? lines.join("\n") : "No diagnostics.",
          };
        },
      },

      lsp_symbols: {
        contract: {
          name: "lsp_symbols",
          description:
            "Inspect language symbols (classes, functions, methods, types) in a document using LSP.",
          risk: "R0",
          concurrencySafe: true,
          inputSchema: lspSymbolsInputSchema,
          outputSchema: lspSymbolsOutputSchema,
        },
        execute: async (
          input: LspSymbolsInput,
          signal?: AbortSignal,
        ): Promise<LspSymbolsOutput> => {
          const abs = await this.resolveWorkspacePath(input.path);
          const match = await this.getClientForFile(abs);
          if (!match) {
            return {
              path: input.path,
              symbols: [],
              total: 0,
              content: this.noServerMessage(input.path),
            };
          }

          await this.syncFromDisk(match.client, abs);
          const raw = await match.client.documentSymbol(abs, signal);
          const symbols = this.flattenSymbols(raw);
          const lines = symbols.map((s) => `${s.kind} ${s.name} line ${s.line}`);

          return {
            path: input.path,
            symbols,
            total: symbols.length,
            content: lines.length > 0 ? lines.join("\n") : "No symbols found.",
          };
        },
      },

      lsp_definition: {
        contract: {
          name: "lsp_definition",
          description:
            "Jump to the definition of a symbol at the specified line and column using LSP.",
          risk: "R0",
          concurrencySafe: true,
          inputSchema: lspDefinitionInputSchema,
          outputSchema: lspDefinitionOutputSchema,
        },
        execute: async (
          input: LspDefinitionInput,
          signal?: AbortSignal,
        ): Promise<LspDefinitionOutput> => {
          const abs = await this.resolveWorkspacePath(input.path);
          const match = await this.getClientForFile(abs);
          if (!match) {
            return {
              definitions: [],
              total: 0,
              content: this.noServerMessage(input.path),
            };
          }

          await this.syncFromDisk(match.client, abs);
          const raw = await match.client.definition(abs, input.line, input.column, signal);
          const definitions: LspLocationItem[] = raw.map((loc) => ({
            path: path.relative(this.workspaceRoot, fileUriToPath(loc.uri)),
            line: loc.range.start.line + 1,
            column: loc.range.start.character + 1,
            endLine: loc.range.end.line + 1,
            endColumn: loc.range.end.character + 1,
          }));

          const lines = definitions.map((d) => `${d.path}:${d.line}:${d.column}`);
          return {
            definitions,
            total: definitions.length,
            content: lines.length > 0 ? lines.join("\n") : "No definition found.",
          };
        },
      },

      lsp_references: {
        contract: {
          name: "lsp_references",
          description:
            "Find all references to a symbol at the specified line and column using LSP.",
          risk: "R0",
          concurrencySafe: true,
          inputSchema: lspReferencesInputSchema,
          outputSchema: lspReferencesOutputSchema,
        },
        execute: async (
          input: LspReferencesInput,
          signal?: AbortSignal,
        ): Promise<LspReferencesOutput> => {
          const abs = await this.resolveWorkspacePath(input.path);
          const match = await this.getClientForFile(abs);
          if (!match) {
            return {
              references: [],
              total: 0,
              content: this.noServerMessage(input.path),
            };
          }

          await this.syncFromDisk(match.client, abs);
          const raw = await match.client.references(abs, input.line, input.column, signal);
          const limit = input.limit ?? 50;
          const references: LspLocationItem[] = raw.slice(0, limit).map((loc) => ({
            path: path.relative(this.workspaceRoot, fileUriToPath(loc.uri)),
            line: loc.range.start.line + 1,
            column: loc.range.start.character + 1,
            endLine: loc.range.end.line + 1,
            endColumn: loc.range.end.character + 1,
          }));

          const lines = references.map((r) => `${r.path}:${r.line}:${r.column}`);
          return {
            references,
            total: raw.length,
            content:
              lines.length > 0
                ? `${lines.join("\n")}${raw.length > references.length ? `\n(showing ${references.length} of ${raw.length})` : ""}`
                : "No references found.",
          };
        },
      },

      lsp_workspace_symbols: {
        contract: {
          name: "lsp_workspace_symbols",
          description: "Search symbols across the entire workspace by name query using LSP.",
          risk: "R0",
          concurrencySafe: true,
          inputSchema: lspWorkspaceSymbolsInputSchema,
          outputSchema: lspWorkspaceSymbolsOutputSchema,
        },
        execute: async (
          input: LspWorkspaceSymbolsInput,
          signal?: AbortSignal,
        ): Promise<LspWorkspaceSymbolsOutput> => {
          const live = [...this.clients.values()].filter((c) => !c.dead);
          if (live.length === 0) {
            return {
              symbols: [],
              total: 0,
              content: "No active language servers available for workspace search.",
            };
          }

          // Ask every running server; one failing server does not hide the others.
          const answers = await Promise.all(
            live.map((c) => c.workspaceSymbol(input.query, signal).catch(() => [])),
          );
          const raw = answers.flat();
          const limit = input.limit ?? 30;
          const symbols = raw.slice(0, limit).map((s: LspWorkspaceSymbol) => {
            // WorkspaceSymbol may omit the range; the file alone is still useful.
            const start = (s.location as { range?: LspWorkspaceSymbol["location"]["range"] }).range
              ?.start;
            return {
              name: s.name,
              kind: SYMBOL_KIND_NAMES[s.kind] ?? `kind-${s.kind}`,
              path: path.relative(this.workspaceRoot, fileUriToPath(s.location.uri)),
              line: (start?.line ?? 0) + 1,
              column: (start?.character ?? 0) + 1,
              containerName: s.containerName,
            };
          });

          const lines = symbols.map((s) => `${s.kind} ${s.name} (${s.path}:${s.line})`);
          return {
            symbols,
            total: symbols.length,
            content: lines.length > 0 ? lines.join("\n") : "No matching workspace symbols found.",
          };
        },
      },
    };
  }

  async shutdownAll(): Promise<void> {
    for (const timer of this.idleTimers.values()) clearTimeout(timer);
    this.idleTimers.clear();
    const clients = [...this.clients.values()];
    this.clients.clear();
    await Promise.all(clients.map((c) => c.shutdown().catch(() => {})));
  }
}
