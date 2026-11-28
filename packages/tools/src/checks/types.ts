import { z } from "zod";

export const checkKindSchema = z.enum(["test", "lint", "typecheck", "build", "format"]);
export type CheckKind = z.infer<typeof checkKindSchema>;

export const runCheckInputSchema = z.object({
  kind: checkKindSchema.describe(
    "Check category to execute: 'test', 'lint', 'typecheck', 'build', or 'format'.",
  ),
  target: z
    .string()
    .optional()
    .describe("Optional file path or package name to scope the check to."),
  fix: z
    .boolean()
    .default(false)
    .describe("Apply safe autofixes for 'lint' or 'format' checks when supported."),
});
export type RunCheckInput = z.infer<typeof runCheckInputSchema>;

export const checkFailureSchema = z.object({
  name: z.string().optional(),
  file: z.string().optional(),
  line: z.number().optional(),
  message: z.string(),
});
export type CheckFailure = z.infer<typeof checkFailureSchema>;

export const checkSummarySchema = z.object({
  passed: z.number().optional(),
  failed: z.number().optional(),
  skipped: z.number().optional(),
  errors: z.number().optional(),
});
export type CheckSummary = z.infer<typeof checkSummarySchema>;

export const runCheckOutputSchema = z.object({
  kind: z.string(),
  command: z.array(z.string()),
  exitCode: z.number().nullable(),
  durationMs: z.number(),
  status: z.enum(["passed", "failed", "error", "timeout", "not_configured"]),
  summary: checkSummarySchema,
  failures: z.array(checkFailureSchema).max(50),
  rawTail: z.string(), // last 8 KB, ANSI stripped
  artifactId: z.string().optional(),
  parser: z.string(), // which summary parser matched, or "generic"
});
export type RunCheckOutput = z.infer<typeof runCheckOutputSchema>;

export interface DetectedCheckCommand {
  kind: CheckKind;
  command: string[];
  source: "settings" | "agents_md" | "manifest";
  confirmed: boolean;
  description?: string | undefined;
}
