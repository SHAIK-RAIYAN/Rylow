import type { ToolSpec } from "@rylow/ai";
import type { ToolContract, ToolExecutionResult } from "@rylow/protocol";
import type { SessionStore } from "../session/store.js";

export interface ToolExecutionContext {
  session: SessionStore;
  signal: AbortSignal;
  callId: string;
  projectRoot: string;
  sessionIndex?: import("../session/index-sqlite.js").SqliteSessionIndex | undefined;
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

  register<TInput, TOutput>(tool: RegisteredTool<TInput, TOutput>): void {
    this.tools.set(tool.contract.name, tool as unknown as RegisteredTool);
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
    return candidates
      .map((c) => ({ name: c, dist: levenshtein(name, c) }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, limit)
      .map((c) => c.name);
  }

  /**
   * Converts registered tools to ToolSpecs for ModelClient request payloads.
   */
  toToolSpecs(): ToolSpec[] {
    return this.list().map((tool) => {
      let jsonSchema: Record<string, unknown> = {
        type: "object",
        properties: {},
      };

      // Zod 4 supports toJSONSchema on schemas
      const schemaAny = tool.contract.inputSchema as unknown as {
        toJSONSchema?: () => Record<string, unknown>;
      };
      if (typeof schemaAny.toJSONSchema === "function") {
        jsonSchema = schemaAny.toJSONSchema();
      }

      return {
        name: tool.contract.name,
        description: tool.contract.description,
        inputSchema: jsonSchema,
      };
    });
  }
}
