import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyPatchContract,
  deletePathContract,
  editFileContract,
  executeApplyPatch,
  executeDeletePath,
  executeEditFile,
  executeMovePath,
  executeReadFile,
  executeWriteFile,
  movePathContract,
  ReadTracker,
  writeFileContract,
} from "../src/index.js";

describe("Edit Tools (write_file, edit_file, apply_patch, move_path, delete_path — M1-T11)", () => {
  let tmpDir: string;
  let tracker: ReadTracker;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-edit-test-"));
    tracker = new ReadTracker();
  });

  afterEach(async () => {
    try {
      await fs.rm(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  describe("Contracts and schemas", () => {
    it("satisfies canonical contract definitions", () => {
      expect(writeFileContract.name).toBe("write_file");
      expect(writeFileContract.risk).toBe("R1");
      expect(writeFileContract.concurrencySafe).toBe(false);

      expect(editFileContract.name).toBe("edit_file");
      expect(editFileContract.risk).toBe("R1");
      expect(editFileContract.concurrencySafe).toBe(false);

      expect(applyPatchContract.name).toBe("apply_patch");
      expect(applyPatchContract.risk).toBe("R1");
      expect(applyPatchContract.concurrencySafe).toBe(false);

      expect(movePathContract.name).toBe("move_path");
      expect(movePathContract.risk).toBe("R1");
      expect(movePathContract.concurrencySafe).toBe(false);

      expect(deletePathContract.name).toBe("delete_path");
      expect(deletePathContract.risk).toBe("R3");
      expect(deletePathContract.concurrencySafe).toBe(false);
    });
  });

  describe("write_file", () => {
    it("creates a new file without prior read", async () => {
      const res = await executeWriteFile(
        { path: "new-file.txt", content: "hello world\n", createDirs: true },
        tmpDir,
        { readTracker: tracker },
      );

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.created).toBe(true);
        expect(res.data.diffStat.added).toBe(2);
      }
      expect(await fs.readFile(path.join(tmpDir, "new-file.txt"), "utf8")).toBe("hello world\n");
      expect(tracker.has("new-file.txt")).toBe(true);
    });

    it("enforces read-before-write: NOT_READ if not read, STALE_READ if modified externally", async () => {
      await fs.writeFile(path.join(tmpDir, "existing.txt"), "line 1\nline 2\n");

      // 1. Overwrite without prior read -> NOT_READ
      const unreadRes = await executeWriteFile(
        { path: "existing.txt", content: "new content", createDirs: true },
        tmpDir,
        { readTracker: tracker },
      );
      expect(unreadRes.ok).toBe(false);
      expect(unreadRes.code).toBe("NOT_READ");

      // 2. Read the file
      await executeReadFile({ path: "existing.txt" }, tmpDir, {
        readTracker: tracker,
      });

      // 3. External modification -> STALE_READ
      await fs.writeFile(path.join(tmpDir, "existing.txt"), "tampered by user in ide\n");
      const staleRes = await executeWriteFile(
        { path: "existing.txt", content: "new content", createDirs: true },
        tmpDir,
        { readTracker: tracker },
      );
      expect(staleRes.ok).toBe(false);
      expect(staleRes.code).toBe("STALE_READ");

      // 4. Re-read and then write succeeds
      await executeReadFile({ path: "existing.txt" }, tmpDir, {
        readTracker: tracker,
      });
      const validRes = await executeWriteFile(
        { path: "existing.txt", content: "valid write\n", createDirs: true },
        tmpDir,
        { readTracker: tracker },
      );
      expect(validRes.ok).toBe(true);
      expect(await fs.readFile(path.join(tmpDir, "existing.txt"), "utf8")).toBe("valid write\n");
    });

    it("preserves CRLF line endings and UTF-8 BOM", async () => {
      const crlfContent = "line1\r\nline2\r\nline3\r\n";
      const bomBuf = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from(crlfContent, "utf8"),
      ]);
      await fs.writeFile(path.join(tmpDir, "bom.txt"), bomBuf);

      await executeReadFile({ path: "bom.txt" }, tmpDir, {
        readTracker: tracker,
      });

      const res = await executeWriteFile(
        { path: "bom.txt", content: "line1\nline2\nnew line\n", createDirs: true },
        tmpDir,
        { readTracker: tracker },
      );

      expect(res.ok).toBe(true);
      const writtenBuf = await fs.readFile(path.join(tmpDir, "bom.txt"));
      // Check BOM preserved
      expect(writtenBuf[0]).toBe(0xef);
      expect(writtenBuf[1]).toBe(0xbb);
      expect(writtenBuf[2]).toBe(0xbf);
      // Check CRLF preserved
      const writtenStr = writtenBuf.subarray(3).toString("utf8");
      expect(writtenStr).toContain("\r\n");
    });
  });

  describe("edit_file", () => {
    it("replaces exact unique string and returns unified diff", async () => {
      const initial = [
        "function add(a: number, b: number): number {",
        "  return a - b; // bug",
        "}",
      ].join("\n");
      await fs.writeFile(path.join(tmpDir, "calc.ts"), initial);

      await executeReadFile({ path: "calc.ts" }, tmpDir, {
        readTracker: tracker,
      });

      const res = await executeEditFile(
        {
          path: "calc.ts",
          edits: [
            {
              old: "  return a - b; // bug",
              new: "  return a + b;",
            },
          ],
        },
        tmpDir,
        { readTracker: tracker },
      );

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.applied).toBe(1);
        expect(res.data.diff).toContain("-  return a - b; // bug");
        expect(res.data.diff).toContain("+  return a + b;");
      }
      expect(await fs.readFile(path.join(tmpDir, "calc.ts"), "utf8")).toContain("return a + b;");
    });

    // P07-T03: a unique whitespace-only mismatch is now applied (with a note) instead of
    // being rejected with a "Did you mean lines" hint.
    it("applies a unique whitespace-only mismatch and reports it", async () => {
      const initial = [
        "// line 1",
        "// line 2",
        "function greet() {",
        '  console.log("hello");',
        "}",
      ].join("\n");
      await fs.writeFile(path.join(tmpDir, "greet.ts"), initial);
      await executeReadFile({ path: "greet.ts" }, tmpDir, {
        readTracker: tracker,
      });

      // Same text, but the model indented it differently than the file: the trim tier
      // applies it and re-indents the replacement to the file's indentation.
      const res = await executeEditFile(
        {
          path: "greet.ts",
          edits: [
            {
              old: '    console.log("hello");',
              new: '    console.log("hi");\n    console.log("there");',
            },
          ],
        },
        tmpDir,
        { readTracker: tracker },
      );

      expect(res.ok).toBe(true);
      if (res.ok) expect(res.data.note).toContain("lines 4-4 ignoring whitespace");
      expect(await fs.readFile(path.join(tmpDir, "greet.ts"), "utf8")).toContain(
        '  console.log("hi");\n  console.log("there");\n}',
      );
    });

    it("refuses a mismatch inside a line (spacing is content, not indentation)", async () => {
      await fs.writeFile(path.join(tmpDir, "greet.ts"), "function greet() {\n}\n");
      await executeReadFile({ path: "greet.ts" }, tmpDir, { readTracker: tracker });
      const res = await executeEditFile(
        { path: "greet.ts", edits: [{ old: "function greet () {", new: "x" }] },
        tmpDir,
        { readTracker: tracker },
      );
      expect(res.ok).toBe(false);
      expect(res.code).toBe("EDIT_NO_MATCH");
    });

    it("reports EDIT_AMBIGUOUS when pattern matches multiple times without replaceAll", async () => {
      const initial = [
        "const x = 1;",
        "const y = 2;",
        "const z = 1;", // x=1 and z=1 both contain "1;"
      ].join("\n");
      await fs.writeFile(path.join(tmpDir, "dup.ts"), initial);
      await executeReadFile({ path: "dup.ts" }, tmpDir, {
        readTracker: tracker,
      });

      const res = await executeEditFile(
        {
          path: "dup.ts",
          edits: [{ old: "1;", new: "99;" }],
        },
        tmpDir,
        { readTracker: tracker },
      );

      expect(res.ok).toBe(false);
      expect(res.code).toBe("EDIT_AMBIGUOUS");
      expect(res.error).toContain("occurs 2 times");

      // With replaceAll: true it succeeds
      const resAll = await executeEditFile(
        {
          path: "dup.ts",
          edits: [{ old: "1;", new: "99;", replaceAll: true }],
        },
        tmpDir,
        { readTracker: tracker },
      );
      expect(resAll.ok).toBe(true);
      const text = await fs.readFile(path.join(tmpDir, "dup.ts"), "utf8");
      expect(text).toBe("const x = 99;\nconst y = 2;\nconst z = 99;");
    });

    it("enforces all-or-nothing: if 2nd edit fails, 1st edit is NOT written", async () => {
      const initial = "const a = 10;\nconst b = 20;\nconst c = 30;\n";
      await fs.writeFile(path.join(tmpDir, "test.ts"), initial);
      await executeReadFile({ path: "test.ts" }, tmpDir, {
        readTracker: tracker,
      });

      const res = await executeEditFile(
        {
          path: "test.ts",
          edits: [
            { old: "const a = 10;", new: "const a = 999;" },
            { old: "non-existent-pattern", new: "nothing" },
          ],
        },
        tmpDir,
        { readTracker: tracker },
      );

      expect(res.ok).toBe(false);
      expect(res.code).toBe("EDIT_NO_MATCH");

      // Verify file on disk was NOT modified at all!
      expect(await fs.readFile(path.join(tmpDir, "test.ts"), "utf8")).toBe(initial);
    });
  });

  describe("apply_patch", () => {
    it("applies Envelope patch format (Add, Update, Delete)", async () => {
      await fs.writeFile(path.join(tmpDir, "foo.txt"), "hello world\n");
      await fs.writeFile(path.join(tmpDir, "del.txt"), "delete me\n");
      await executeReadFile({ path: "foo.txt" }, tmpDir, {
        readTracker: tracker,
      });
      await executeReadFile({ path: "del.txt" }, tmpDir, {
        readTracker: tracker,
      });

      const patch = [
        "*** Begin Patch",
        "*** Add File: created.txt",
        "+line from patch 1",
        "+line from patch 2",
        "*** Update File: foo.txt",
        "@@ context",
        "-hello world",
        "+hello patched world",
        "*** Delete File: del.txt",
        "*** End Patch",
      ].join("\n");

      const res = await executeApplyPatch({ patch }, tmpDir, {
        readTracker: tracker,
      });

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.files.length).toBe(3);
      }

      // Check Add
      expect(await fs.readFile(path.join(tmpDir, "created.txt"), "utf8")).toContain(
        "line from patch 1",
      );
      // Check Update
      expect(await fs.readFile(path.join(tmpDir, "foo.txt"), "utf8")).toBe("hello patched world\n");
      // Check Delete moved to trash
      expect(await fs.stat(path.join(tmpDir, "del.txt")).catch(() => null)).toBeNull();
      const trash = await fs.readdir(path.join(tmpDir, ".rylow", "trash"));
      expect(trash.some((f) => f.includes("del.txt"))).toBe(true);
    });

    it("applies Unified Diff patch format", async () => {
      await fs.writeFile(path.join(tmpDir, "file.py"), "x = 1\ny = 2\n");
      await executeReadFile({ path: "file.py" }, tmpDir, {
        readTracker: tracker,
      });

      const diffPatch = [
        "--- a/file.py",
        "+++ b/file.py",
        "@@ -1,2 +1,2 @@",
        " x = 1",
        "-y = 2",
        "+y = 99",
      ].join("\n");

      const res = await executeApplyPatch({ patch: diffPatch }, tmpDir, {
        readTracker: tracker,
      });

      expect(res.ok).toBe(true);
      expect(await fs.readFile(path.join(tmpDir, "file.py"), "utf8")).toBe("x = 1\ny = 99\n");
    });

    it("fails with PATCH_CONFLICT when a hunk fails, writing nothing (all-or-nothing)", async () => {
      await fs.writeFile(path.join(tmpDir, "f1.txt"), "content 1\n");
      await fs.writeFile(path.join(tmpDir, "f2.txt"), "content 2\n");
      await executeReadFile({ path: "f1.txt" }, tmpDir, {
        readTracker: tracker,
      });
      await executeReadFile({ path: "f2.txt" }, tmpDir, {
        readTracker: tracker,
      });

      const conflictPatch = [
        "*** Begin Patch",
        "*** Update File: f1.txt",
        "@@ context",
        "-content 1",
        "+new content 1",
        "*** Update File: f2.txt",
        "@@ bad context",
        "-wrong line that does not exist",
        "+new content 2",
        "*** End Patch",
      ].join("\n");

      const res = await executeApplyPatch({ patch: conflictPatch }, tmpDir, {
        readTracker: tracker,
      });

      expect(res.ok).toBe(false);
      expect(res.code).toBe("PATCH_CONFLICT");

      // Verify f1 was NOT written because f2 had a conflict
      expect(await fs.readFile(path.join(tmpDir, "f1.txt"), "utf8")).toBe("content 1\n");
    });

    it("dryRun simulates patch application without touching disk", async () => {
      await fs.writeFile(path.join(tmpDir, "dry.txt"), "original\n");
      await executeReadFile({ path: "dry.txt" }, tmpDir, {
        readTracker: tracker,
      });

      const patch = [
        "*** Begin Patch",
        "*** Update File: dry.txt",
        "@@ context",
        "-original",
        "+simulated new",
        "*** End Patch",
      ].join("\n");

      const res = await executeApplyPatch({ patch, dryRun: true }, tmpDir, {
        readTracker: tracker,
      });

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.data.diff).toContain("-original");
        expect(res.data.diff).toContain("+simulated new");
      }
      // Disk content remains unchanged
      expect(await fs.readFile(path.join(tmpDir, "dry.txt"), "utf8")).toBe("original\n");
    });
  });

  describe("move_path and delete_path", () => {
    it("moves a path safely within workspace", async () => {
      await fs.writeFile(path.join(tmpDir, "src.txt"), "move me\n");
      const res = await executeMovePath({ from: "src.txt", to: "dest.txt" }, tmpDir);

      expect(res.ok).toBe(true);
      expect(existsSync(path.join(tmpDir, "src.txt"))).toBe(false);
      expect(await fs.readFile(path.join(tmpDir, "dest.txt"), "utf8")).toBe("move me\n");
    });

    it("delete_path moves target into .rylow/trash/ and refuses workspace root", async () => {
      // 1. Refuse deleting workspace root
      const rootRes = await executeDeletePath({ path: "." }, tmpDir);
      expect(rootRes.ok).toBe(false);
      expect(rootRes.code).toBe("POLICY_DENIED");

      // 2. Normal file deletion -> moved to trash
      await fs.writeFile(path.join(tmpDir, "to-trash.txt"), "trash me\n");
      const res = await executeDeletePath({ path: "to-trash.txt" }, tmpDir);

      expect(res.ok).toBe(true);
      expect(existsSync(path.join(tmpDir, "to-trash.txt"))).toBe(false);

      const trashEntries = await fs.readdir(path.join(tmpDir, ".rylow", "trash"));
      expect(trashEntries.some((e) => e.includes("to-trash.txt"))).toBe(true);
    });
  });
});
