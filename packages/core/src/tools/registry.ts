import type { ToolSpec } from "@rylow/ai";
import type { ToolContract, ToolExecutionResult } from "@rylow/protocol";
import { z } from "zod";
import type { SessionStore } from "../session/store.js";

export interface ToolExecutionContext {
  session: SessionStore;
  signal: AbortSignal;
  callId: string;
  projectRoot: string;
  sessionIndex?: import("../session/index-sqlite.js").SqliteSessionIndex | undefined;
  /** Subagent orchestrator (delegate, agent_wait, agent_cancel); undefined when agents are off. */
  orchestrator?: import("../orchestrator/orchestrator.js").Orchestrator | undefined;
  /** Optional live-output sink for tools that stream (e.g. shell). */
  onOutput?: ((stream: "stdout" | "stderr", text: string) => void) | undefined;
}

export interface RegisteredTool<TInput = unknown, TOutput = unknown> {
  contract: ToolContract<TInput, TOutput>;
  execute: (input: TInput, ctx: ToolExecutionContext) => Promise<ToolExecutionResult<TOutput>>;
}

/**
 * Calculates Levenshtein distance between two strings for typo suggestions.
 */
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const d: number[][] = [];

  for (let i = 0; i <= m; i++) {
    d[i] = [i];
  }
  for (let j = 0; j <= n; j++) {
    const row = d[0];
    if (row) row[j] = j;
  }

  for (let j = 1; j <= n; j++) {
    for (let i = 1; i <= m; i++) {
      const prevRow = d[i - 1];
      const curRow = d[i];
      if (!prevRow || !curRow) continue;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const valAbove = prevRow[j] ?? 0;
      const valLeft = curRow[j - 1] ?? 0;
      const valDiag = prevRow[j - 1] ?? 0;
      curRow[j] = Math.min(valAbove + 1, valLeft + 1, valDiag + cost);
    }
  }

  return d[m]?.[n] ?? 0;
}

export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>();
  /** Registered and callable, but not advertised to the model (lazy MCP tools). */
  private readonly hidden = new Set<string>();

  register<TInput, TOutput>(tool: RegisteredTool<TInput, TOutput>): void {
    this.tools.set(tool.contract.name, tool as unknown as RegisteredTool);
  }

  /** Removes a tool (e.g. when an MCP server is refreshed). */
  unregister(name: string): boolean {
    this.hidden.delete(name);
    return this.tools.delete(name);
  }

  /** Keeps a registered tool callable but out of the specs sent to the model. */
  hide(name: string): void {
    if (this.tools.has(name)) this.hidden.add(name);
  }

  /** Advertises a previously hidden tool again. */
  reveal(name: string): void {
    this.hidden.delete(name);
  }

  isHidden(name: string): boolean {
    return this.hidden.has(name);
  }

  /** Tools advertised to the model (everything not hidden). */
  listVisible(): RegisteredTool[] {
    return this.list().filter((t) => !this.hidden.has(t.contract.name));
  }

  get(name: string): RegisteredTool | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  list(): RegisteredTool[] {
    return Array.from(this.tools.values());
  }

  /**
   * Finds nearest tool names when an unknown tool is invoked.
   */
  findNearestNames(name: string, limit = 3): string[] {
    const candidates = Array.from(this.tools.keys());
    // Only close names: an unrelated "Did you mean" pushes the model to the wrong tool.
    return candidates
      .map((c) => ({ name: c, dist: levenshtein(name, c) }))
      .filter((c) => c.dist <= Math.max(2, Math.floor(name.length / 3)))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, limit)
      .map((c) => c.name);
  }

  /**
   * Converts registered tools to ToolSpecs for ModelClient request payloads.
   */
  toToolSpecs(): ToolSpec[] {
    return this.listVisible().map((tool) => {
      let jsonSchema: Record<string, unknown> = {
        type: "object",
        properties: {},
      };

      // io: "input" describes what the model must send, so .default() fields
      // are optional rather than required; unrepresentable types become {}.
      // The top-level $schema is dropped: providers (Gemini) reject it.
      const schema = tool.contract.inputSchema as unknown;
      if (tool.contract.jsonSchema) {
        // Remote-owned schema (MCP): sent verbatim, the server validates the details.
        jsonSchema = { ...tool.contract.jsonSchema };
      } else if (schema && typeof schema === "object" && "_zod" in schema) {
        // Duck-typed (Zod 4 schemas carry _zod) so a second zod copy still works.
        const { $schema: _drop, ...rest } = z.toJSONSchema(schema as z.ZodType, {
          io: "input",
          unrepresentable: "any",
        }) as Record<string, unknown>;
        jsonSchema = rest;
      }

      return {
        name: tool.contract.name,
        description: tool.contract.description,
        inputSchema: jsonSchema,
      };
    });
  }
}
