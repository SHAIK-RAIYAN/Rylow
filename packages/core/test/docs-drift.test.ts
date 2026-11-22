import { describe, expect, it } from "vitest";
import {
  checkDocDrift,
  extractExportedSignatures,
  normalizeSignatureText,
} from "../src/docs/drift.js";

describe("Documentation Drift Detector & docs-sync (M5-T12 / I11 / F5)", () => {
  describe("Signature Extraction & Normalization", () => {
    it("normalizes signature text cleanly", () => {
      const raw = "  function  foo ( a :  string , b ?: number ) :  boolean ; // inline comment ";
      expect(normalizeSignatureText(raw)).toBe(
        "function foo ( a : string , b ?: number ) : boolean",
      );
    });

    it("extracts exported functions, interfaces, types, classes, and constants", () => {
      const source = [
        "export function calculateBudget(maxTurns: number, costCeiling: number): number {",
        "  return maxTurns * costCeiling;",
        "}",
        "",
        "export interface SessionMetrics {",
        "  totalTokens: number;",
        "}",
        "",
        "export type ApprovalLevel = 'R0' | 'R1' | 'R2' | 'R3';",
        "",
        "export class AgentSessionManager {",
        "}",
        "",
        "export const DEFAULT_TIMEOUT_SEC: number = 300;",
      ].join("\n");

      const sigs = extractExportedSignatures(source, "src/index.ts");
      expect(sigs).toHaveLength(5);

      const fnSig = sigs.find((s) => s.name === "calculateBudget");
      expect(fnSig?.kind).toBe("function");
      expect(fnSig?.signature).toBe(
        "function calculateBudget(maxTurns: number, costCeiling: number): number",
      );

      const ifSig = sigs.find((s) => s.name === "SessionMetrics");
      expect(ifSig?.kind).toBe("interface");

      const typeSig = sigs.find((s) => s.name === "ApprovalLevel");
      expect(typeSig?.kind).toBe("type");

      const constSig = sigs.find((s) => s.name === "DEFAULT_TIMEOUT_SEC");
      expect(constSig?.kind).toBe("const");
    });
  });

  describe("Doc Drift Detection (checkDocDrift)", () => {
    it("flags a changed exported signature in the fixture (F5 test criterion)", () => {
      // Source code exports function with updated parameter: (maxTurns: number, costCeiling: number, currency = 'USD')
      const sourceFile = {
        path: "packages/core/src/budget.ts",
        content: [
          "export function calculateBudget(maxTurns: number, costCeiling: number, currency: string = 'USD'): number {",
          "  return maxTurns * costCeiling;",
          "}",
        ].join("\n"),
      };

      // Documentation fixture specifies outdated signature: (maxTurns: number, costCeiling: number)
      const docFile = {
        path: "docs/blueprint/product/SETTINGS.md",
        content: [
          "# Budget Settings",
          "",
          "```ts",
          "function calculateBudget(maxTurns: number, costCeiling: number): number",
          "```",
        ].join("\n"),
      };

      const report = checkDocDrift({
        sourceFiles: [sourceFile],
        docFiles: [docFile],
      });

      expect(report.driftDetected).toBe(true);
      expect(report.items).toHaveLength(1);

      const drift = report.items[0];
      expect(drift?.kind).toBe("SIGNATURE_MISMATCH");
      expect(drift?.symbol).toBe("calculateBudget");
      expect(drift?.expectedSignature).toBe(
        "function calculateBudget(maxTurns: number, costCeiling: number): number",
      );
      expect(drift?.actualSignature).toBe(
        "function calculateBudget(maxTurns: number, costCeiling: number, currency: string = 'USD'): number",
      );
      expect(drift?.reason).toContain("doc specifies");
    });

    it("flags obsolete documented functions that are no longer exported in code", () => {
      const sourceFile = {
        path: "packages/core/src/index.ts",
        content: "export function activeFunction(): void {}",
      };

      const docFile = {
        path: "docs/api.md",
        content: [
          "```ts",
          "function activeFunction(): void",
          "function deprecatedDeletedFunction(x: number): boolean",
          "```",
        ].join("\n"),
      };

      const report = checkDocDrift({
        sourceFiles: [sourceFile],
        docFiles: [docFile],
      });

      expect(report.driftDetected).toBe(true);
      const obsolete = report.items.find((i) => i.kind === "OBSOLETE_IN_DOCS");
      expect(obsolete).toBeDefined();
      expect(obsolete?.symbol).toBe("deprecatedDeletedFunction");
    });

    it("returns driftDetected = false when code and documentation match perfectly", () => {
      const sourceFile = {
        path: "packages/core/src/auth.ts",
        content: "export function verifyApiKey(key: string): boolean { return true; }",
      };

      const docFile = {
        path: "docs/auth.md",
        content: ["# Auth", "```ts", "function verifyApiKey(key: string): boolean", "```"].join(
          "\n",
        ),
      };

      const report = checkDocDrift({
        sourceFiles: [sourceFile],
        docFiles: [docFile],
      });

      expect(report.driftDetected).toBe(false);
      expect(report.items).toHaveLength(0);
      expect(report.summary).toContain("in sync");
    });
  });
});
