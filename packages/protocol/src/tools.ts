import { z } from "zod";
import { type RiskLevel, riskLevelSchema } from "./events.js";

export { type RiskLevel, riskLevelSchema };

export const approvalModeSchema = z.enum(["plan", "ask", "auto-edit", "auto", "yolo"]);
export type ApprovalMode = z.infer<typeof approvalModeSchema>;

/**
 * Standard contract for all tools in Rylow
 */
export interface ToolContract<TInput = unknown, TOutput = unknown> {
  name: string;
  description: string;
  inputSchema: z.ZodType<TInput>;
  outputSchema: z.ZodType<TOutput>;
  risk: RiskLevel;
  concurrencySafe: boolean; // true for R0 tools that can run concurrently in parallel batches
  /** Dynamic risk. `ctx.workspaceRoot` lets path-aware classifiers resolve relative targets. */
  riskOf?: ((input: TInput, ctx?: { workspaceRoot?: string | undefined }) => RiskLevel) | undefined;
  /**
   * Raw JSON Schema sent to the model instead of one derived from inputSchema.
   * Used by tools whose schema is owned by a remote server (MCP); inputSchema
   * then only needs to be permissive and the server validates the details.
   */
  jsonSchema?: Record<string, unknown> | undefined;
  /**
   * Turns a result into what the model reads. Without it the executor sends
   * JSON.stringify(data). Text tools (shell, read_file, grep, diffs) render plain text
   * with a one-line header, so the output budget cuts readable text, never JSON.
   * `summary` is one short line for the UI card.
   */
  render?(
    data: TOutput,
    info: { ok: boolean; error?: string | undefined },
  ): { modelText: string; summary?: string | undefined };
}

export const toolDescriptorSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  risk: riskLevelSchema,
  concurrencySafe: z.boolean(),
  inputJsonSchema: z.record(z.string(), z.unknown()).optional(),
  outputJsonSchema: z.record(z.string(), z.unknown()).optional(),
});
export type ToolDescriptor = z.infer<typeof toolDescriptorSchema>;

export const toolExecutionResultSchema = z.object({
  ok: z.boolean(),
  data: z.unknown().optional(),
  error: z.string().optional(),
  code: z.string().optional(),
  artifactId: z.string().optional(),
});
/** An image a tool hands to the model (read_file on a small png/jpg/gif/webp). */
export interface ToolImagePart {
  mediaType: string;
  base64: string;
}

export type ToolExecutionResult<T = unknown> = {
  ok: boolean;
  data?: T;
  /**
   * Images for the model. The loop turns them into image content parts only when the active
   * model supports vision; otherwise they are dropped and the text result stands alone.
   */
  images?: ToolImagePart[];
  error?: string;
  code?: string;
  artifactId?: string;
};

/**
 * Canonical tool names registered in Rylow (from CANONICAL_SPEC §7 & §14)
 */
export const CANONICAL_TOOL_NAMES = [
  "read_file",
  "read_many",
  "list_dir",
  "glob",
  "grep",
  "repo_map",
  "semantic_search",
  "write_file",
  "edit_file",
  "apply_patch",
  "move_path",
  "delete_path",
  "shell",
  "process_start",
  "process_status",
  "process_wait",
  "process_stop",
  "git_status",
  "git_diff",
  "git_log",
  "git_branch",
  "git_commit",
  "git_worktree",
  "checkpoint",
  "run_check",
  "web_search",
  "web_fetch",
  "todo_write",
  "ask_user",
  "delegate",
  "agent_wait",
  "agent_send",
  "agent_cancel",
  "skill_load",
  "recall",
  "memory_write",
  "batch",
  "file_outline",
  "find_references",
  "diagnostics",
  "view_image",
  "notebook_edit",
  "http_request",
] as const;

export type CanonicalToolName = (typeof CANONICAL_TOOL_NAMES)[number];

export function defineToolContract<TInput, TOutput>(
  contract: ToolContract<TInput, TOutput>,
): ToolContract<TInput, TOutput> {
  // Validate basic shape
  if (!contract.name || typeof contract.name !== "string") {
    throw new Error("ToolContract requires a non-empty string name");
  }
  if (!contract.description || typeof contract.description !== "string") {
    throw new Error(`ToolContract '${contract.name}' requires a non-empty string description`);
  }
  riskLevelSchema.parse(contract.risk);
  if (typeof contract.concurrencySafe !== "boolean") {
    throw new Error(`ToolContract '${contract.name}' requires a boolean concurrencySafe`);
  }
  return contract;
}
