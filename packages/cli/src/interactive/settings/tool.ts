import { defineToolContract, type ToolContract, type ToolExecutionResult } from "@rylow/protocol";
import { z } from "zod";
import type { SettingsService } from "./service.js";

export const updateSettingsInputSchema = z.object({
  changes: z
    .array(
      z.object({
        key: z.string().min(1).describe("Dotted settings key, e.g. ui.theme"),
        value: z.union([z.string(), z.number(), z.boolean(), z.null()]).describe("The new value"),
      }),
    )
    .min(1)
    .max(8),
  scope: z
    .enum(["user", "project"])
    .optional()
    .describe("user (default) applies everywhere; project applies to this folder only"),
  reason: z.string().min(1).max(300).describe("One short sentence: what the user asked for"),
});
export type UpdateSettingsInput = z.infer<typeof updateSettingsInputSchema>;

export interface UpdateSettingsOutput {
  applied: { key: string; from: string; to: string }[];
  message: string;
}

export const updateSettingsContract: ToolContract<UpdateSettingsInput, UpdateSettingsOutput> =
  defineToolContract({
    name: "update_settings",
    description:
      "Change Rylow's own settings (theme, mouse capture, screen mode, show reasoning, accent color, " +
      "compaction threshold, repo map, post-edit checks, reasoning effort). Use ONLY when the user " +
      "explicitly asks to change how Rylow looks or behaves, for example 'use the light theme' or " +
      "'turn off mouse capture'. Never call it on your own initiative. The user sees the change and " +
      "must approve it. It cannot change API keys, permissions, approval modes, rules or the " +
      "sandbox; tell the user to use /settings for those.",
    inputSchema: updateSettingsInputSchema,
    outputSchema: z.object({
      applied: z.array(z.object({ key: z.string(), from: z.string(), to: z.string() })),
      message: z.string(),
    }) as unknown as z.ZodType<UpdateSettingsOutput>,
    risk: "R1",
    concurrencySafe: false,
  });

/** Runs the tool through the same service the /settings view uses. Approval happens before this runs. */
export async function executeUpdateSettings(
  input: UpdateSettingsInput,
  service: SettingsService,
): Promise<ToolExecutionResult<UpdateSettingsOutput>> {
  const res = await service.apply(
    input.changes.map((c) => ({ key: c.key, value: c.value })),
    input.scope ?? "user",
    "model",
  );
  if (!res.ok && res.applied.length === 0) {
    return { ok: false, error: res.message, code: "SETTINGS_REJECTED" };
  }
  return {
    ok: res.ok,
    ...(res.ok ? {} : { error: res.message, code: "SETTINGS_SAVE_FAILED" }),
    data: {
      applied: res.applied.map((c) => ({ key: c.key, from: c.from, to: c.to })),
      message: res.message,
    },
  };
}

/** Rows for the approval card: "Theme: dark → light", or the reason a change is refused. */
export function describeUpdate(
  input: UpdateSettingsInput,
  service: SettingsService,
): { rows: string[]; refused?: string } {
  const planned = service.plan(
    input.changes.map((c) => ({ key: c.key, value: c.value })),
    input.scope ?? "user",
    "model",
  );
  if (!planned.ok) {
    return {
      rows: input.changes.map((c) => `${c.key}: ${String(c.value)}`),
      refused: planned.error,
    };
  }
  const rows = service.describe(planned.changes);
  if ((input.scope ?? "user") === "project") rows.push("Only for this folder");
  return { rows };
}
