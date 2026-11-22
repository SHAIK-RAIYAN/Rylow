import * as path from "node:path";
import type { ToolContract } from "@rylow/protocol";
import { fileUriToPath, type LspClient } from "./client.js";
import {
  type LspDefinitionInput,
  type LspDefinitionOutput,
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
      (async () => {
        // In default mode without external spawn runner, return null (handled gracefully)
        return null;
      });
  }

  registerClient(serverName: string, client: LspClient): void {
    this.clients.set(serverName, client);
  }

  async getClientForFile(
    filePath: string,
  ): Promise<{ client: LspClient; serverName: string } | null> {
    if (!this.settings.enabled) return null;

    const ext = path.extname(filePath).toLowerCase();
    for (const [serverName, config] of Object.entries(this.settings.servers)) {
      if (config.extensions.includes(ext)) {
        let client = this.clients.get(serverName);
        if (!client) {
          const created = await this.spawnClientFn(serverName, config, this.workspaceRoot);
          if (created) {
            await created.initialize();
            this.clients.set(serverName, created);
            client = created;
          }
        }
        if (client) {
          return { client, serverName };
        }
      }
    }
    return null;
  }

  /**
   * Waits for diagnostics after an edit and returns a compact diagnostic report.
   * Normative reference: docs/blueprint/integrations/ACP_AND_LSP.md §B2
   */
  async formatDiagnosticsAfterEdit(
    changedFiles: string[],
    waitMs?: number,
  ): Promise<string | null> {
    if (!this.settings.enabled || !this.settings.diagnosticsAfterEdit) {
      return null;
    }

    const effectiveWaitMs = waitMs ?? this.settings.diagnosticsWaitMs;
    const reports: string[] = [];

    for (const file of changedFiles) {
      const match = await this.getClientForFile(file);
      if (!match) continue;

      const { client, serverName } = match;
      const diags = await client.waitForDiagnostics(file, effectiveWaitMs);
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
    return reports.join("\n");
  }

  private flattenSymbols(symbols: LspDocumentSymbol[]): LspSymbolItem[] {
    const result: LspSymbolItem[] = [];

    function traverse(syms: LspDocumentSymbol[]) {
      for (const s of syms) {
        const kindName = SYMBOL_KIND_NAMES[s.kind] ?? `kind-${s.kind}`;
        result.push({
          name: s.name,
          kind: kindName,
          line: s.range.start.line + 1,
          character: s.range.start.character + 1,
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
    lsp_symbols: {
      contract: ToolContract<LspSymbolsInput, LspSymbolsOutput>;
      execute: (input: LspSymbolsInput) => Promise<LspSymbolsOutput>;
    };
    lsp_definition: {
      contract: ToolContract<LspDefinitionInput, LspDefinitionOutput>;
      execute: (input: LspDefinitionInput) => Promise<LspDefinitionOutput>;
    };
    lsp_references: {
      contract: ToolContract<LspReferencesInput, LspReferencesOutput>;
      execute: (input: LspReferencesInput) => Promise<LspReferencesOutput>;
    };
    lsp_workspace_symbols: {
      contract: ToolContract<LspWorkspaceSymbolsInput, LspWorkspaceSymbolsOutput>;
      execute: (input: LspWorkspaceSymbolsInput) => Promise<LspWorkspaceSymbolsOutput>;
    };
  } {
    return {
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
        execute: async (input: LspSymbolsInput): Promise<LspSymbolsOutput> => {
          const match = await this.getClientForFile(input.path);
          if (!match) {
            return {
              path: input.path,
              symbols: [],
              total: 0,
              content: `No active language server found for '${input.path}'.`,
            };
          }

          const raw = await match.client.documentSymbol(input.path);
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
        execute: async (input: LspDefinitionInput): Promise<LspDefinitionOutput> => {
          const match = await this.getClientForFile(input.path);
          if (!match) {
            return {
              definitions: [],
              total: 0,
              content: `No active language server found for '${input.path}'.`,
            };
          }

          const raw = await match.client.definition(input.path, input.line, input.column);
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
        execute: async (input: LspReferencesInput): Promise<LspReferencesOutput> => {
          const match = await this.getClientForFile(input.path);
          if (!match) {
            return {
              references: [],
              total: 0,
              content: `No active language server found for '${input.path}'.`,
            };
          }

          const raw = await match.client.references(input.path, input.line, input.column);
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
            total: references.length,
            content: lines.length > 0 ? lines.join("\n") : "No references found.",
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
        execute: async (input: LspWorkspaceSymbolsInput): Promise<LspWorkspaceSymbolsOutput> => {
          // Use first available client for workspace symbol queries
          const clientEntry = this.clients.values().next().value;
          if (!clientEntry) {
            return {
              symbols: [],
              total: 0,
              content: "No active language servers available for workspace search.",
            };
          }

          const raw = await clientEntry.workspaceSymbol(input.query);
          const limit = input.limit ?? 30;
          const symbols = raw.slice(0, limit).map((s: LspWorkspaceSymbol) => ({
            name: s.name,
            kind: SYMBOL_KIND_NAMES[s.kind] ?? `kind-${s.kind}`,
            path: path.relative(this.workspaceRoot, fileUriToPath(s.location.uri)),
            line: s.location.range.start.line + 1,
            column: s.location.range.start.character + 1,
            containerName: s.containerName,
          }));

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
    for (const [, client] of this.clients) {
      await client.shutdown();
    }
    this.clients.clear();
  }
}
