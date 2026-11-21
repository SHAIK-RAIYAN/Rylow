import {
  defineToolContract,
  planItemSchema,
  type ToolContract,
  type ToolExecutionResult,
} from "@rylow/protocol";
import { z } from "zod";

export const todoWriteInputSchema = z.object({
  plan: z.array(planItemSchema).describe("The complete list of plan items for the task ledger"),
});
export type TodoWriteInput = z.infer<typeof todoWriteInputSchema>;

export const todoWriteOutputSchema = z.object({
  updatedCount: z.number(),
  plan: z.array(planItemSchema),
});
export type TodoWriteOutput = z.infer<typeof todoWriteOutputSchema>;

export const todoWriteContract: ToolContract<TodoWriteInput, TodoWriteOutput> = defineToolContract({
  name: "todo_write",
  description:
    "Replaces the entire plan in the task ledger with the updated list of task items and statuses.",
  inputSchema: todoWriteInputSchema,
  outputSchema: todoWriteOutputSchema,
  risk: "R0",
  concurrencySafe: false,
});

export async function executeTodoWrite(
  input: TodoWriteInput,
): Promise<ToolExecutionResult<TodoWriteOutput>> {
  return {
    ok: true,
    data: {
      updatedCount: input.plan.length,
      plan: input.plan,
    },
  };
}
