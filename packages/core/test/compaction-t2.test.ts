import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEmptyTaskLedger, generateEventId } from "@rylow/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reattachWorkingSetT2 } from "../src/context/compaction-t2.js";

describe("Compaction T2: Working-Set Re-attach Fresh Reads (M2-T05)", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-t2-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("re-reads fresh content directly from disk, never attaching stale in-memory copies", async () => {
    const filePath = path.join(tmpDir, "src", "service.ts");
    await fs.mkdir(path.dirname(filePath), { recursive: true });

    // Step 1: Initial file state on disk
    await fs.writeFile(filePath, 'export const version = "1.0.0";', "utf8");

    const ledger = createEmptyTaskLedger("Service refactor");
    ledger.filesChanged.push({
      path: "src/service.ts",
      ops: ["create"],
      lastEvent: generateEventId(),
      checkpoint: "cp_1",
    });

    // Step 2: External change occurs on disk (e.g. git checkout, edit tool, or user)
    await fs.writeFile(filePath, 'export const version = "2.0.0"; // externally updated', "utf8");

    // Step 3: Run T2 re-attach
    const res = await reattachWorkingSetT2({
      workspaceRoot: tmpDir,
      ledger,
    });

    expect(res.files.length).toBe(1);
    const file = res.files[0];
    if (!file) throw new Error("Expected file");

    expect(file.path).toBe("src/service.ts");
    // Verify fresh read was obtained, NOT any old/stale version
    expect(file.content).toBe('export const version = "2.0.0"; // externally updated');
    expect(res.staleAvoided).toContain("src/service.ts");
    expect(res.omitted.length).toBe(0);
  });

  it("drops deleted files and prevents stale copy re-attachment", async () => {
    const filePath = path.join(tmpDir, "src", "temporary.ts");
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, "const temp = true;", "utf8");

    const ledger = createEmptyTaskLedger("Clean temporary files");
    ledger.filesChanged.push({
      path: "src/temporary.ts",
      ops: ["create", "delete"],
      lastEvent: generateEventId(),
      checkpoint: "cp_1",
    });

    // Delete file from disk
    await fs.rm(filePath);

    const res = await reattachWorkingSetT2({
      workspaceRoot: tmpDir,
      ledger,
    });

    expect(res.files.length).toBe(0);
    expect(res.omitted.length).toBe(1);
    expect(res.omitted[0]?.path).toBe("src/temporary.ts");
    expect(res.omitted[0]?.reason).toBe("not_found");
    expect(res.omitted[0]?.details).toContain("prevent stale copy re-attachment");
  });

  it("selects the 5 most recently touched files (L1 rule)", async () => {
    const ledger = createEmptyTaskLedger("Multiple files edited");
    await fs.mkdir(path.join(tmpDir, "src"), { recursive: true });

    // Create 8 files on disk and in ledger
    for (let i = 1; i <= 8; i++) {
      const p = `src/file${i}.ts`;
      await fs.writeFile(path.join(tmpDir, p), `export const f${i} = ${i};`, "utf8");
      ledger.filesChanged.push({
        path: p,
        ops: ["create"],
        lastEvent: generateEventId(),
        checkpoint: "cp_1",
      });
    }

    const res = await reattachWorkingSetT2({
      workspaceRoot: tmpDir,
      ledger,
      maxFiles: 5,
    });

    // Only 5 most recent files are re-attached (files 8, 7, 6, 5, 4)
    expect(res.files.length).toBe(5);
    const paths = res.files.map((f) => f.path);
    expect(paths).toEqual([
      "src/file8.ts",
      "src/file7.ts",
      "src/file6.ts",
      "src/file5.ts",
      "src/file4.ts",
    ]);
  });

  it("truncates large files around anchor lines with omission markers", async () => {
    const filePath = path.join(tmpDir, "src", "large.ts");
    await fs.mkdir(path.dirname(filePath), { recursive: true });

    // Create 600 line file
    const lines: string[] = [];
    for (let i = 1; i <= 600; i++) {
      lines.push(`// Line ${i}: code statement`);
    }
    await fs.writeFile(filePath, lines.join("\n"), "utf8");

    const ledger = createEmptyTaskLedger("Fix failure in large file");
    ledger.filesChanged.push({
      path: "src/large.ts",
      ops: ["edit"],
      lastEvent: generateEventId(),
      checkpoint: "cp_1",
    });

    // Failing test check pointing to line 300
    ledger.checks.push({
      kind: "test",
      command: "npm test",
      status: "fail",
      failing: ["src/large.ts:300"],
      event: generateEventId(),
      atFilesVersion: "h1",
    });

    const res = await reattachWorkingSetT2({
      workspaceRoot: tmpDir,
      ledger,
      maxLinesPerFile: 500,
      anchorLinePadding: 40,
    });

    expect(res.files.length).toBe(1);
    const file = res.files[0];
    if (!file) throw new Error("Expected file");

    expect(file.truncated).toBe(true);
    expect(file.content).toContain("⟦lines 1–259 omitted⟧");
    expect(file.content).toContain("// Line 300: code statement");
    expect(file.content).toContain("⟦lines 341–600 omitted⟧");
    expect(file.anchorLines).toEqual([260, 340]);
  });

  it("enforces workspace path jail and workingSetMaxTokens limits", async () => {
    const ledger = createEmptyTaskLedger("Security and budget boundaries");
    // 1. Path escaping jail
    ledger.filesChanged.push({
      path: "../outside.ts",
      ops: ["edit"],
      lastEvent: generateEventId(),
      checkpoint: "cp_1",
    });

    // 2. Normal file on disk
    const normalPath = path.join(tmpDir, "src", "ok.ts");
    await fs.mkdir(path.dirname(normalPath), { recursive: true });
    await fs.writeFile(normalPath, "export const ok = true;", "utf8");
    ledger.filesChanged.push({
      path: "src/ok.ts",
      ops: ["edit"],
      lastEvent: generateEventId(),
      checkpoint: "cp_1",
    });

    // 3. Second file that will exceed tight budget
    const secondPath = path.join(tmpDir, "src", "second.ts");
    await fs.writeFile(secondPath, "export const second = true;", "utf8");
    ledger.filesChanged.push({
      path: "src/second.ts",
      ops: ["edit"],
      lastEvent: generateEventId(),
      checkpoint: "cp_1",
    });

    const res = await reattachWorkingSetT2({
      workspaceRoot: tmpDir,
      ledger,
      workingSetMaxTokens: 10, // tight budget allowing only 1 small file (~7-8 tokens)
    });

    // File outside jail was rejected
    const jailOmitted = res.omitted.find((o) => o.path === "../outside.ts");
    expect(jailOmitted).toBeDefined();
    expect(jailOmitted?.reason).toBe("out_of_jail");

    // First valid file attached
    expect(res.files.some((f) => f.path === "src/second.ts")).toBe(true);

    // Second file exceeded budget
    const budgetOmitted = res.omitted.find((o) => o.reason === "budget_exceeded");
    expect(budgetOmitted).toBeDefined();
  });
});
