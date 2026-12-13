import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  areFindingsSimilar,
  computeJaccardSimilarity,
  dedupeAndMergeFindings,
  estimateReviewCost,
  formatReviewReport,
  normalizeReviewPath,
  parseModelReviewResponse,
  runMultiModelReview,
  tokenizeText,
  verifyReviewFindings,
} from "../src/review/index.js";
import type { ModelReviewResult, RawReviewFinding, ReviewFinding } from "../src/review/types.js";

describe("Multi-Model Parallel Code Review (M5-T09 / RB-9)", () => {
  describe("Deduplication & Semantic Merging", () => {
    it("normalizes file paths cleanly", () => {
      expect(normalizeReviewPath("src\\auth\\jwt.ts")).toBe("src/auth/jwt.ts");
      expect(normalizeReviewPath("   SRC/AUTH/JWT.TS  ")).toBe("src/auth/jwt.ts");
    });

    it("tokenizes text and calculates Jaccard similarity", () => {
      const tokensA = tokenizeText("Missing JWT signature validation in verify handler");
      const tokensB = tokenizeText("JWT signature not validated in verify function");
      const sim = computeJaccardSimilarity(tokensA, tokensB);
      expect(sim).toBeGreaterThan(0.3);
    });

    it("detects similar findings within line ±3 in the same file", () => {
      const findingA: RawReviewFinding = {
        severity: "critical",
        file: "src/auth/jwt.ts",
        line: 42,
        claim: "Missing signature verification before token decoding",
        evidence: "jwt.decode(token)",
      };

      const findingB: RawReviewFinding = {
        severity: "warning",
        file: "src/auth/jwt.ts",
        line: 44, // within ±3
        claim: "JWT decode called without verify check",
        evidence: "jwt.decode(token)",
      };

      expect(areFindingsSimilar(findingA, findingB)).toBe(true);
    });

    it("does not merge findings in different files or lines > 3 apart", () => {
      const findingA: RawReviewFinding = {
        severity: "critical",
        file: "src/auth/jwt.ts",
        line: 42,
        claim: "Missing signature verification",
        evidence: "jwt.decode(token)",
      };

      const findingDiffFile: RawReviewFinding = {
        severity: "critical",
        file: "src/auth/session.ts",
        line: 42,
        claim: "Missing signature verification",
        evidence: "jwt.decode(token)",
      };

      const findingDiffLine: RawReviewFinding = {
        severity: "critical",
        file: "src/auth/jwt.ts",
        line: 55, // > 3 lines apart
        claim: "Different error handling issue",
        evidence: "throw err",
      };

      expect(areFindingsSimilar(findingA, findingDiffFile)).toBe(false);
      expect(areFindingsSimilar(findingA, findingDiffLine)).toBe(false);
    });

    it("deduplicates findings across multiple models, marking multi-model agreement", () => {
      const findingsByModel = [
        {
          model: "claude-3-5-sonnet",
          findings: [
            {
              severity: "critical" as const,
              file: "src/auth/jwt.ts",
              line: 42,
              claim: "Missing signature verification allows forged JWTs",
              evidence: "jwt.decode(token)",
            },
            {
              severity: "suggestion" as const,
              file: "src/utils.ts",
              line: 10,
              claim: "Prefer const over let",
              evidence: "let x = 1;",
            },
          ],
        },
        {
          model: "gpt-4o",
          findings: [
            {
              severity: "warning" as const,
              file: "src/auth/jwt.ts",
              line: 43, // within ±3
              claim: "Insecure JWT decoding without signature check",
              evidence: "jwt.decode(token)",
            },
          ],
        },
      ];

      const merged = dedupeAndMergeFindings(findingsByModel);
      expect(merged).toHaveLength(2);

      // The jwt.ts finding should be agreed upon by both models
      const jwtFinding = merged.find((f) => f.file === "src/auth/jwt.ts");
      expect(jwtFinding).toBeDefined();
      expect(jwtFinding?.agreed).toBe(true);
      expect(jwtFinding?.agreeingModels).toContain("claude-3-5-sonnet");
      expect(jwtFinding?.agreeingModels).toContain("gpt-4o");
      expect(jwtFinding?.severity).toBe("critical"); // elevated to highest severity

      // The utils.ts finding is single model
      const utilsFinding = merged.find((f) => f.file === "src/utils.ts");
      expect(utilsFinding).toBeDefined();
      expect(utilsFinding?.agreed).toBe(false);
      expect(utilsFinding?.agreeingModels).toEqual(["claude-3-5-sonnet"]);
    });
  });

  describe("Verification against Workspace Files", () => {
    it("verifies findings against files on disk and rejects security violations", async () => {
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-review-test-"));
      try {
        const authDir = path.join(tempDir, "src", "auth");
        await fs.mkdir(authDir, { recursive: true });
        const filePath = path.join(authDir, "jwt.ts");
        const fileContent = [
          "// JWT authentication module",
          "export function parseToken(token: string) {",
          "  // Decode without checking signature",
          "  const decoded = jwt.decode(token);",
          "  return decoded;",
          "}",
        ].join("\n");
        await fs.writeFile(filePath, fileContent, "utf-8");

        const findings: ReviewFinding[] = [
          {
            id: "rev_1",
            severity: "critical",
            file: "src/auth/jwt.ts",
            line: 4,
            claim: "Insecure JWT decoding",
            evidence: "jwt.decode(token)",
            model: "claude-3-5-sonnet",
            agreeingModels: ["claude-3-5-sonnet", "gpt-4o"],
            agreed: true,
            verified: false,
          },
          {
            id: "rev_2",
            severity: "warning",
            file: "src/auth/jwt.ts",
            line: 50, // out of range
            claim: "Missing error check",
            evidence: "catch (err)",
            model: "gpt-4o",
            agreeingModels: ["gpt-4o"],
            agreed: false,
            verified: false,
          },
          {
            id: "rev_3",
            severity: "nitpick",
            file: "../../../etc/passwd", // jail traversal
            line: 1,
            claim: "Forbidden path",
            evidence: "root:",
            model: "claude-3-5-sonnet",
            agreeingModels: ["claude-3-5-sonnet"],
            agreed: false,
            verified: false,
          },
        ];

        const verified = await verifyReviewFindings(findings, tempDir);
        expect(verified).toHaveLength(3);

        const f1 = verified.find((f) => f.id === "rev_1");
        expect(f1?.verified).toBe(true);

        const f2 = verified.find((f) => f.id === "rev_2");
        expect(f2?.verified).toBe(false);
        expect(f2?.verificationNote).toContain("exceeds");

        const f3 = verified.find((f) => f.id === "rev_3");
        expect(f3?.verified).toBe(false);
        expect(f3?.verificationNote).toContain("jail");
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe("Cost Estimation & Parsing", () => {
    it("estimates cost accurately and flags confirmation when exceeding threshold", () => {
      const shortDiff = "diff --git a/file.ts b/file.ts\n+const x = 1;";
      const costShort = estimateReviewCost(["claude-3-5-sonnet", "gpt-4o"], shortDiff);
      expect(costShort).toBeGreaterThan(0);
      expect(costShort).toBeLessThan(0.1);

      // Huge diff exceeding 0.50 threshold
      const hugeDiff = "A".repeat(400_000);
      const costHuge = estimateReviewCost(
        ["claude-3-5-sonnet", "gpt-4o", "gemini-1-5-pro"],
        hugeDiff,
      );
      expect(costHuge).toBeGreaterThan(0.5);
    });

    it("parses JSON response and markdown code blocks", () => {
      const jsonResponse = JSON.stringify({
        findings: [
          {
            severity: "critical",
            file: "src/db.ts",
            line: 15,
            claim: "SQL injection vulnerability",
            // biome-ignore lint/suspicious/noTemplateCurlyInString: test fixture
            evidence: "query(`SELECT * FROM users WHERE id = ${id}`)",
          },
        ],
      });

      const parsed1 = parseModelReviewResponse(jsonResponse);
      expect(parsed1).toHaveLength(1);
      expect(parsed1[0]?.severity).toBe("critical");

      const markdownResponse = `Here is my review:\n\`\`\`json\n${jsonResponse}\n\`\`\`\nHope this helps!`;
      const parsed2 = parseModelReviewResponse(markdownResponse);
      expect(parsed2).toHaveLength(1);
      expect(parsed2[0]?.claim).toBe("SQL injection vulnerability");
    });
  });

  describe("Review Engine Execution & Report Formatting", () => {
    it("runs parallel multi-model review end-to-end with mock reviewers", async () => {
      const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-review-e2e-"));
      try {
        const filePath = path.join(tempDir, "index.ts");
        await fs.writeFile(
          filePath,
          "const apiSecret = 'hardcoded_key';\nfunction run() { return apiSecret; }\n",
          "utf-8",
        );

        const diff = "diff --git a/index.ts b/index.ts\n+const apiSecret = 'hardcoded_key';\n";

        const mockReviewerFn = async (
          model: string,
          _diff: string,
          _root: string,
        ): Promise<ModelReviewResult> => {
          if (model === "claude-3-5-sonnet") {
            return {
              model,
              findings: [
                {
                  severity: "critical",
                  file: "index.ts",
                  line: 1,
                  claim: "Hardcoded API secret in source code",
                  evidence: "const apiSecret = 'hardcoded_key'",
                },
              ],
              summary: "Found hardcoded credential",
              durationMs: 120,
              tokens: { input: 200, output: 50 },
            };
          }

          return {
            model,
            findings: [
              {
                severity: "warning",
                file: "index.ts",
                line: 1,
                claim: "Secret credentials hardcoded in codebase",
                evidence: "apiSecret = 'hardcoded_key'",
              },
            ],
            summary: "Credential exposure detected",
            durationMs: 150,
            tokens: { input: 200, output: 45 },
          };
        };

        const result = await runMultiModelReview({
          workspaceRoot: tempDir,
          models: ["claude-3-5-sonnet", "gpt-4o"],
          diff,
          reviewerFn: mockReviewerFn,
        });

        expect(result.models).toEqual(["claude-3-5-sonnet", "gpt-4o"]);
        expect(result.mergedFindings).toHaveLength(1);
        expect(result.agreementCount).toBe(1);
        expect(result.verifiedCount).toBe(1);

        const finding = result.mergedFindings[0];
        expect(finding?.agreed).toBe(true);
        expect(finding?.verified).toBe(true);
        expect(finding?.severity).toBe("critical");

        const formatted = formatReviewReport(result);
        expect(formatted).toContain("Parallel Code Review");
        expect(formatted).toContain("AGREED by claude-3-5-sonnet, gpt-4o");
        expect(formatted).toContain("✓ VERIFIED");
        expect(formatted).toContain("1 critical");
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    it("handles empty diff cleanly", async () => {
      const result = await runMultiModelReview({
        workspaceRoot: process.cwd(),
        diff: "",
      });

      expect(result.mergedFindings).toHaveLength(0);
      const report = formatReviewReport(result);
      expect(report).toContain("No changes to review");
    });

    it("reports NO_REVIEWER instead of a clean result when no reviewer is injected (P11-T01)", async () => {
      const result = await runMultiModelReview({
        workspaceRoot: process.cwd(),
        models: ["test/model"],
        diff: ["diff --git a/x.ts b/x.ts", "+++ b/x.ts", "+const a = 1;", ""].join("\n"),
      });

      expect(result.error).toBe("NO_REVIEWER");
      expect(result.mergedFindings).toHaveLength(0);
      expect(formatReviewReport(result)).toContain("NO_REVIEWER");
      expect(formatReviewReport(result)).not.toContain("No issues");
    });
  });
});
