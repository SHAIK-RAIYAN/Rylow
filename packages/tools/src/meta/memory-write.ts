import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { z } from "zod";

export const memoryWriteInputSchema = z.object({
  kind: z
    .enum([
      "architecture",
      "convention",
      "command",
      "gotcha",
      "dependency",
      "decision",
      "preference",
    ])
    .describe("Category of memory fact"),
  text: z.string().max(1000).describe("The durable fact or decision to record in memory"),
  rationale: z.string().max(1000).optional().describe("Rationale or context for this fact"),
  sources: z
    .array(z.string())
    .max(10)
    .default([])
    .describe("Source paths, line ranges, or event IDs"),
  supersedes: z.string().optional().describe("ID of an existing memory fact this supersedes"),
});
export type MemoryWriteInput = z.infer<typeof memoryWriteInputSchema>;

export const memoryWriteOutputSchema = z.object({
  id: z.string(),
  status: z.enum(["proposed", "accepted"]),
  message: z.string(),
});
export type MemoryWriteOutput = z.infer<typeof memoryWriteOutputSchema>;

export const memoryWriteContract: ToolContract<MemoryWriteInput, MemoryWriteOutput> =
  defineToolContract({
    name: "memory_write",
    description: "Proposes or records a durable project memory fact or architecture decision.",
    inputSchema: memoryWriteInputSchema,
    outputSchema: memoryWriteOutputSchema,
    risk: "R1",
    concurrencySafe: false,
  });

export interface MemoryWriteHandler {
  proposeFact: (input: MemoryWriteInput) => Promise<{
    id: string;
    status: "proposed" | "accepted";
    message?: string | undefined;
  }>;
}

export async function executeMemoryWrite(
  input: MemoryWriteInput,
  handler?: MemoryWriteHandler | undefined,
): Promise<ToolExecutionResult<MemoryWriteOutput>> {
  if (handler) {
    try {
      const res = await handler.proposeFact(input);
      return {
        ok: true,
        data: {
          id: res.id,
          status: res.status,
          message: res.message ?? `Memory fact ${res.id} recorded with status '${res.status}'`,
        },
      };
    } catch (err: unknown) {
      return {
        ok: false,
        error: (err as Error).message,
        code: "MEMORY_WRITE_ERROR",
      };
    }
  }

  // Fallback in memory proposal
  const id = `mf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return {
    ok: true,
    data: {
      id,
      status: "proposed",
      message: `Memory fact ${id} proposed (requires user acceptance in /memory)`,
    },
  };
}
