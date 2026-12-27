import { defineToolContract, type ToolContract } from "@rylow/protocol";
import { z } from "zod";
import type { McpBridgeOutput } from "./bridge.js";
import type { McpConnection, McpToolDef } from "./types.js";

export interface LazyToolEntry {
  server: string;
  toolDef: McpToolDef;
  connection: McpConnection;
  contract: ToolContract<Record<string, unknown>, McpBridgeOutput>;
}

export interface McpSearchToolsInput {
  query: string;
  server?: string | undefined;
}

export interface McpSearchToolsOutput {
  results: Array<{
    server: string;
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }>;
}

const mcpSearchToolsInputSchema = z.record(z.string(), z.unknown());

const mcpSearchToolsOutputSchema = z.object({
  results: z.array(
    z.object({
      server: z.string(),
      name: z.string(),
      description: z.string(),
      inputSchema: z.record(z.string(), z.unknown()),
    }),
  ),
});

/**
 * Computes BM25 score for ranking tools.
 */
function bm25Score(
  queryTerms: string[],
  docText: string,
  avgDocLen: number,
  k1 = 1.2,
  b = 0.75,
): number {
  const docTokens = docText.toLowerCase().split(/\W+/).filter(Boolean);
  const docLen = docTokens.length || 1;
  let score = 0;

  for (const term of queryTerms) {
    const termFreq = docTokens.filter((t) => t === term || t.includes(term)).length;
    if (termFreq > 0) {
      const num = termFreq * (k1 + 1);
      const denom = termFreq + k1 * (1 - b + b * (docLen / avgDocLen));
      score += num / denom;
    }
  }

  return score;
}

/**
 * Manages lazy tool exposure to prevent prompt bloat when servers expose dozens of tools.
 * Normative reference: MCP.md §6
 */
export class McpLazyExposureManager {
  readonly lazyThreshold: number;
  private _allTools: Map<string, LazyToolEntry> = new Map();
  private _stickyTools: Set<string> = new Set();
  readonly maxSticky = 30;

  constructor(options: { lazyThreshold?: number | undefined } = {}) {
    this.lazyThreshold = options.lazyThreshold ?? 20;
  }

  registerTool(entry: LazyToolEntry): void {
    this._allTools.set(entry.contract.name, entry);
  }

  /** Drops every tool of one server (before it is listed again). */
  removeServer(server: string): void {
    for (const [name, entry] of this._allTools) {
      if (entry.server === server) {
        this._allTools.delete(name);
        this._stickyTools.delete(name);
      }
    }
  }

  clear(): void {
    this._allTools.clear();
    this._stickyTools.clear();
  }

  get isLazy(): boolean {
    return this._allTools.size > this.lazyThreshold;
  }

  /**
   * Searches tools using BM25 and marks up to 8 top matches as sticky for this session.
   */
  searchTools(query: string, serverFilter?: string): McpSearchToolsOutput["results"] {
    const queryTerms = query.toLowerCase().split(/\W+/).filter(Boolean);
    if (queryTerms.length === 0) return [];

    let candidates = Array.from(this._allTools.values());
    if (serverFilter) {
      candidates = candidates.filter((c) => c.server === serverFilter);
    }

    const totalLen = candidates.reduce(
      (acc, c) => acc + `${c.toolDef.name} ${c.toolDef.description ?? ""}`.length,
      0,
    );
    const avgDocLen = candidates.length ? totalLen / candidates.length : 1;

    const scored = candidates
      .map((entry) => {
        const text = `${entry.toolDef.name} ${entry.toolDef.description ?? ""}`;
        const score = bm25Score(queryTerms, text, avgDocLen);
        return { entry, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);

    // Make top matches sticky for the rest of the session
    for (const item of scored) {
      if (this._stickyTools.size < this.maxSticky) {
        this._stickyTools.add(item.entry.contract.name);
      }
    }

    return scored.map(({ entry }) => ({
      server: entry.server,
      name: entry.contract.name,
      description: entry.toolDef.description ?? "",
      inputSchema: entry.toolDef.inputSchema,
    }));
  }

  /**
   * Returns deterministic list of exposed tool contracts:
   * - In eager mode: all tools sorted by server then name.
   * - In lazy mode: mcp_search_tools meta-tool + sticky tools.
   */
  getExposedContracts(): Array<ToolContract<Record<string, unknown>, unknown>> {
    if (!this.isLazy) {
      return Array.from(this._allTools.values())
        .sort((a, b) => {
          if (a.server !== b.server) return a.server.localeCompare(b.server);
          return a.toolDef.name.localeCompare(b.toolDef.name);
        })
        .map((e) => e.contract);
    }

    // Lazy mode: search meta-tool + sticky tools
    const metaTool = defineToolContract({
      name: "mcp_search_tools",
      description:
        "Searches available MCP external tools by keywords when tools are in lazy mode. Returns tool schemas and activates them for direct invocation.",
      inputSchema: mcpSearchToolsInputSchema,
      outputSchema: mcpSearchToolsOutputSchema,
      risk: "R0",
      concurrencySafe: true,
    });

    const stickyEntries = Array.from(this._stickyTools)
      .map((name) => this._allTools.get(name))
      .filter((e): e is LazyToolEntry => e !== undefined)
      .sort((a, b) => {
        if (a.server !== b.server) return a.server.localeCompare(b.server);
        return a.toolDef.name.localeCompare(b.toolDef.name);
      })
      .map((e) => e.contract);

    return [metaTool, ...stickyEntries];
  }
}
