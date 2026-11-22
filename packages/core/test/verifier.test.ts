import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { SubagentResult } from "@rylow/protocol";
import { describe, expect, it } from "vitest";
import {
  UNVERIFIED_ADVISORY_HEADER,
  validateSubagentResult,
  verifySubagentEvidence,
  verifySubagentResult,
} from "../src/orchestrator/verifier.js";

describe("Subagent Result Contract & Verification Hook (M4-T02)", () => {
  describe("validateSubagentResult (Zod contract & normalization)", () => {
    it("validates conforming result object", () => {
      const valid: SubagentResult = {
        id: "agt_01",
        role: "explore",
        status: "completed",
        summary: "Explored directory layout.",
        findings: [
          { claim: "Found main entry point.", evidence: ["src/index.ts:1"], confidence: "high" },
        ],
        artifacts: [],
        filesChanged: [],
        checks: [],
        assumptions: [],
        risks: [],
        usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.001, turns: 1 },
        transcript: "transcript.jsonl",
      };

      const result = validateSubagentResult(valid);
      expect(result.id).toBe("agt_01");
      expect(result.status).toBe("completed");
      expect(result.findings.length).toBe(1);
    });

    it("truncates summary exceeding 6000 characters", () => {
      const longSummary = "a".repeat(7000);
      const input = {
        id: "agt_long",
        role: "explore",
        status: "completed",
        summary: longSummary,
        findings: [],
        artifacts: [],
        filesChanged: [],
        checks: [],
        assumptions: [],
        risks: [],
        usage: { inputTokens: 10, outputTokens: 10, costUsd: 0, turns: 1 },
        transcript: "transcript.jsonl",
      };

      const result = validateSubagentResult(input);
      expect(result.summary.length).toBeLessThanOrEqual(6000);
      expect(result.summary).toContain("[summary truncated to 6000 characters]");
    });

    it("extracts and parses JSON wrapped in markdown codeblock", () => {
      const markdownJson = `Here is my subagent report:
\`\`\`json
{
  "id": "agt_parsed",
  "role": "review",
  "status": "completed",
  "summary": "Code review complete.",
  "findings": [],
  "artifacts": [],
  "filesChanged": [],
  "checks": [],
  "assumptions": [],
  "risks": [],
  "usage": { "inputTokens": 200, "outputTokens": 100, "costUsd": 0.002, "turns": 2 },
  "transcript": "events.jsonl"
}
\`\`\`
Hope this helps!`;

      const result = validateSubagentResult(markdownJson);
      expect(result.id).toBe("agt_parsed");
      expect(result.role).toBe("review");
      expect(result.status).toBe("completed");
    });

    it("synthesizes partial fallback if raw output is completely non-conforming", () => {
      const garbage = "I did some work but didn't output JSON.";
      const result = validateSubagentResult(garbage, "agt_fallback");

      expect(result.id).toBe("agt_fallback");
      expect(result.status).toBe("partial");
      expect(result.summary).toBe(garbage);
      expect(result.risks).toContain("Failed to parse structured JSON result from subagent");
    });
  });

  describe("verifySubagentEvidence (path:line existence)", () => {
    it("validates existing file and line ranges", () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-verif-"));
      try {
        const filePath = path.join(tempDir, "sample.ts");
        fs.writeFileSync(filePath, "line 1\nline 2\nline 3\nline 4\nline 5\n");

        const findings: SubagentResult["findings"] = [
          {
            claim: "Function declared on line 2",
            evidence: ["sample.ts:2"],
            confidence: "high",
          },
          {
            claim: "Block spans lines 2 to 4",
            evidence: ["sample.ts:2-4"],
            confidence: "medium",
          },
        ];

        const verified = verifySubagentEvidence(findings, tempDir);
        expect(verified.length).toBe(2);
        expect(verified[0]?.verified).toBe(true);
        expect(verified[1]?.verified).toBe(true);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("flags non-existent files and out-of-range line references as invalid", () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-verif-"));
      try {
        const filePath = path.join(tempDir, "sample.ts");
        fs.writeFileSync(filePath, "line 1\nline 2\n");

        const findings: SubagentResult["findings"] = [
          {
            claim: "Phantom file claim",
            evidence: ["nonexistent.ts:1"],
            confidence: "high",
          },
          {
            claim: "Line out of range",
            evidence: ["sample.ts:999"],
            confidence: "high",
          },
        ];

        const verified = verifySubagentEvidence(findings, tempDir);
        expect(verified[0]?.verified).toBe(false);
        expect(verified[0]?.evidenceDetails[0]?.reason).toContain("does not exist in workspace");

        expect(verified[1]?.verified).toBe(false);
        expect(verified[1]?.evidenceDetails[0]?.reason).toContain("out of range");
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("blocks path jail escapes in evidence paths", () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-verif-"));
      try {
        const findings: SubagentResult["findings"] = [
          {
            claim: "Traversing out of bounds",
            evidence: ["../../etc/passwd:1"],
            confidence: "high",
          },
        ];

        const verified = verifySubagentEvidence(findings, tempDir);
        expect(verified[0]?.verified).toBe(false);
        expect(verified[0]?.evidenceDetails[0]?.reason).toContain("Path jail violation");
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe("verifySubagentResult (Main-agent verification hook & unverified-done = 0)", () => {
    it("enforces unverified-done = 0: marks unverifiedDone=true if files changed without main checks", () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-verif-"));
      try {
        const samplePath = path.join(tempDir, "code.ts");
        fs.writeFileSync(samplePath, "const x = 1;\n");

        const result: SubagentResult = {
          id: "agt_writer",
          role: "implement",
          status: "completed",
          summary: "Implemented feature in code.ts",
          findings: [{ claim: "Added declaration.", evidence: ["code.ts:1"], confidence: "high" }],
          artifacts: [],
          filesChanged: ["code.ts"], // Changed files!
          checks: [{ command: "npm test", status: "pass", event: "evt_1" }], // Worktree checks only
          assumptions: [],
          risks: [],
          usage: { inputTokens: 50, outputTokens: 25, costUsd: 0.001, turns: 1 },
          transcript: "transcript.jsonl",
        };

        // Case 1: Main checks have NOT re-run in main tree
        const unverifiedReport = verifySubagentResult(result, {
          workspaceRoot: tempDir,
          mainTreeChecksRan: false,
        });

        expect(unverifiedReport.verifiedDone).toBe(false);
        expect(unverifiedReport.unverifiedDone).toBe(true);
        expect(unverifiedReport.advisoryHeader).toBe(UNVERIFIED_ADVISORY_HEADER);

        // Case 2: Main checks HAVE re-run in main tree
        const verifiedReport = verifySubagentResult(result, {
          workspaceRoot: tempDir,
          mainTreeChecksRan: true,
        });

        expect(verifiedReport.verifiedDone).toBe(true);
        expect(verifiedReport.unverifiedDone).toBe(false);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("verifies read-only subagents directly when all evidence exists", () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "rylow-verif-"));
      try {
        const samplePath = path.join(tempDir, "read.ts");
        fs.writeFileSync(samplePath, "export const y = 2;\n");

        const result: SubagentResult = {
          id: "agt_reader",
          role: "explore",
          status: "completed",
          summary: "Explored read.ts",
          findings: [{ claim: "Found constant y", evidence: ["read.ts:1"], confidence: "high" }],
          artifacts: [],
          filesChanged: [], // No files changed
          checks: [],
          assumptions: [],
          risks: [],
          usage: { inputTokens: 20, outputTokens: 10, costUsd: 0.0001, turns: 1 },
          transcript: "transcript.jsonl",
        };

        const report = verifySubagentResult(result, { workspaceRoot: tempDir });
        expect(report.verifiedDone).toBe(true);
        expect(report.unverifiedDone).toBe(false);
        expect(report.evidenceChecks.valid).toBe(1);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });
});
