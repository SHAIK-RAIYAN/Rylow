import { z } from "zod";

// --- LSP Protocol Primitives ---

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspLocation {
  uri: string;
  range: LspRange;
}

export type LspDiagnosticSeverity = 1 | 2 | 3 | 4; // 1: Error, 2: Warning, 3: Information, 4: Hint

export interface LspDiagnostic {
  range: LspRange;
  severity?: LspDiagnosticSeverity;
  code?: number | string;
  source?: string;
  message: string;
}

export interface LspDocumentSymbol {
  name: string;
  detail?: string;
  kind: number;
  range: LspRange;
  selectionRange: LspRange;
  children?: LspDocumentSymbol[];
}

export interface LspWorkspaceSymbol {
  name: string;
  kind: number;
  location: LspLocation;
  containerName?: string;
}

export const SYMBOL_KIND_NAMES: Record<number, string> = {
  1: "file",
  2: "module",
  3: "namespace",
  4: "package",
  5: "class",
  6: "method",
  7: "property",
  8: "field",
  9: "constructor",
  10: "enum",
  11: "interface",
  12: "function",
  13: "variable",
  14: "constant",
  15: "string",
  16: "number",
  17: "boolean",
  18: "array",
  19: "object",
  20: "key",
  21: "null",
  22: "enum-member",
  23: "struct",
  24: "event",
  25: "operator",
  26: "type-parameter",
};

// --- Model Tool Schemas ---

export const lspDiagnosticsInputSchema = z.object({
  path: z.string().describe("Relative or absolute file path to get diagnostics for"),
});
export type LspDiagnosticsInput = z.infer<typeof lspDiagnosticsInputSchema>;

export const lspDiagnosticsOutputSchema = z.object({
  path: z.string(),
  diagnostics: z.array(
    z.object({
      line: z.number(),
      column: z.number(),
      severity: z.string(),
      code: z.string().optional(),
      message: z.string(),
    }),
  ),
  total: z.number(),
  content: z.string(),
});
export type LspDiagnosticsOutput = z.infer<typeof lspDiagnosticsOutputSchema>;

export const lspSymbolsInputSchema = z.object({
  path: z.string().describe("Relative or absolute file path to inspect symbols for"),
});
export type LspSymbolsInput = z.infer<typeof lspSymbolsInputSchema>;

export const lspSymbolItemSchema = z.object({
  name: z.string(),
  kind: z.string(),
  line: z.number(),
  character: z.number(),
  detail: z.string().optional(),
});
export type LspSymbolItem = z.infer<typeof lspSymbolItemSchema>;

export const lspSymbolsOutputSchema = z.object({
  path: z.string(),
  symbols: z.array(lspSymbolItemSchema),
  total: z.number(),
  content: z.string(),
});
export type LspSymbolsOutput = z.infer<typeof lspSymbolsOutputSchema>;

export const lspDefinitionInputSchema = z.object({
  path: z.string().describe("File path of the reference"),
  line: z.number().int().min(1).describe("1-based line number"),
  column: z.number().int().min(1).describe("1-based column number"),
});
export type LspDefinitionInput = z.infer<typeof lspDefinitionInputSchema>;

export const lspLocationItemSchema = z.object({
  path: z.string(),
  line: z.number(),
  column: z.number(),
  endLine: z.number(),
  endColumn: z.number(),
});
export type LspLocationItem = z.infer<typeof lspLocationItemSchema>;

export const lspDefinitionOutputSchema = z.object({
  definitions: z.array(lspLocationItemSchema),
  total: z.number(),
  content: z.string(),
});
export type LspDefinitionOutput = z.infer<typeof lspDefinitionOutputSchema>;

export const lspReferencesInputSchema = z.object({
  path: z.string().describe("File path to look up references for"),
  line: z.number().int().min(1).describe("1-based line number"),
  column: z.number().int().min(1).describe("1-based column number"),
  limit: z.number().int().positive().max(100).optional().default(50),
});
export type LspReferencesInput = z.infer<typeof lspReferencesInputSchema>;

export const lspReferencesOutputSchema = z.object({
  references: z.array(lspLocationItemSchema),
  total: z.number(),
  content: z.string(),
});
export type LspReferencesOutput = z.infer<typeof lspReferencesOutputSchema>;

export const lspWorkspaceSymbolsInputSchema = z.object({
  query: z.string().describe("Symbol name query to search across the workspace"),
  limit: z.number().int().positive().max(100).optional().default(30),
});
export type LspWorkspaceSymbolsInput = z.infer<typeof lspWorkspaceSymbolsInputSchema>;

export const lspWorkspaceSymbolsOutputSchema = z.object({
  symbols: z.array(
    z.object({
      name: z.string(),
      kind: z.string(),
      path: z.string(),
      line: z.number(),
      column: z.number(),
      containerName: z.string().optional(),
    }),
  ),
  total: z.number(),
  content: z.string(),
});
export type LspWorkspaceSymbolsOutput = z.infer<typeof lspWorkspaceSymbolsOutputSchema>;

export interface LspServerConfig {
  command: string[];
  extensions: string[];
  rootMarkers: string[];
}
