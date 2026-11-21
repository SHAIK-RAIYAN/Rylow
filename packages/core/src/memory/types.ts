import { z } from "zod";

export const MemoryFactKindSchema = z.enum([
  "architecture",
  "convention",
  "command",
  "gotcha",
  "dependency",
  "decision",
  "preference",
]);
export type MemoryFactKind = z.infer<typeof MemoryFactKindSchema>;

export const MemoryFactStatusSchema = z.enum([
  "active",
  "proposed",
  "stale",
  "superseded",
  "rejected",
]);
export type MemoryFactStatus = z.infer<typeof MemoryFactStatusSchema>;

export const MemoryFactAnchorSchema = z.object({
  path: z.string(),
  lines: z.tuple([z.number(), z.number()]).optional(),
  hash: z.string(), // sha256 of anchored content
});
export type MemoryFactAnchor = z.infer<typeof MemoryFactAnchorSchema>;

export const MemoryFactSourceSchema = z.object({
  session: z.string().optional(),
  event: z.string().optional(),
  by: z.enum(["user", "model", "import"]),
  untrusted: z.boolean().optional(),
});
export type MemoryFactSource = z.infer<typeof MemoryFactSourceSchema>;

export const MemoryFactSchema = z.object({
  id: z.string(),
  kind: MemoryFactKindSchema,
  text: z.string().max(1000),
  rationale: z.string().max(1000).optional(),
  anchors: z.array(MemoryFactAnchorSchema).default([]),
  source: MemoryFactSourceSchema,
  status: MemoryFactStatusSchema,
  supersedes: z.string().optional(),
  createdAt: z.string(),
  verifiedAt: z.string(),
});
export type MemoryFact = z.infer<typeof MemoryFactSchema>;

export interface MemoryDecisionEntry {
  index: number;
  title: string;
  date: string;
  context: string;
  decision: string;
  rationale?: string | undefined;
  sources?: string[] | undefined;
  supersedes?: string | undefined;
}
