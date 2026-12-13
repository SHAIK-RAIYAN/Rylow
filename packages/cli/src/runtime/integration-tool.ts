import type { RegisteredTool } from "@rylow/core";
import { defineToolContract, type ToolContract } from "@rylow/protocol";

/** An integration-library tool: contract plus an execute that returns raw data or throws. */
export interface IntegrationToolDef<TInput = never, TOutput = unknown> {
  contract: ToolContract<TInput, TOutput>;
  execute: (input: TInput, signal?: AbortSignal) => Promise<TOutput>;
  /** Optional shaping of the returned data before the model sees it. */
  project?: ((data: TOutput) => unknown) | undefined;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Adapts an integration tool (raw value or throw) to the registry shape
 * ({ok, data | error}). Risk, name, description, schemas and riskOf are kept,
 * so the tool goes through the same policy and approval path as a built-in.
 */
export function wrapIntegrationTool<TInput, TOutput>(
  def: IntegrationToolDef<TInput, TOutput>,
): RegisteredTool<TInput, unknown> {
  const c = def.contract;
  const contract = defineToolContract<TInput, unknown>({
    name: c.name,
    description: c.description,
    inputSchema: c.inputSchema,
    outputSchema: c.outputSchema as ToolContract<TInput, unknown>["outputSchema"],
    risk: c.risk,
    concurrencySafe: c.concurrencySafe,
    ...(c.riskOf ? { riskOf: c.riskOf } : {}),
    ...(c.jsonSchema ? { jsonSchema: c.jsonSchema } : {}),
  });
  return {
    contract,
    execute: async (input, ctx) => {
      try {
        const data = await def.execute(input, ctx.signal);
        return { ok: true, data: def.project ? def.project(data) : data };
      } catch (e) {
        return { ok: false, error: errorMessage(e) };
      }
    },
  };
}
