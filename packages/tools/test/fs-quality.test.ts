import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  executeApplyPatch,
  executeEditFile,
  executeReadFile,
  executeWriteFile,
  ReadTracker,
} from "../src/index.js";

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

describe("fs tool quality (Phase 07)", () => {
  let tmpDir: string;
  let tracker: ReadTracker;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-fsq-"));
    tracker = new ReadTracker();
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function read(rel: string): Promise<void> {
    const res = await executeReadFile({ path: rel }, tmpDir, { readTracker: tracker });
    expect(res.ok).toBe(true);
  }

  describe("UTF-8 BOM (P07-T01)", () => {
    it("edit_file keeps exactly one BOM and CRLF", async () => {
      await fs.writeFile(
        path.join(tmpDir, "a.ps1"),
        Buffer.concat([BOM, Buffer.from("a\r\nb\r\n")]),
      );
      await read("a.ps1");
      const res = await executeEditFile(
        { path: "a.ps1", edits: [{ old: "a", new: "c", replaceAll: false }] },
        tmpDir,
        { readTracker: tracker },
      );
      expect(res.ok).toBe(true);
      const bytes = await fs.readFile(path.join(tmpDir, "a.ps1"));
      expect(bytes.equals(Buffer.concat([BOM, Buffer.from("c\r\nb\r\n")]))).toBe(true);
    });

    it("apply_patch keeps exactly one BOM", async () => {
      await fs.writeFile(
        path.join(tmpDir, "b.cs"),
        Buffer.concat([BOM, Buffer.from("x\r\ny\r\n")]),
      );
      await read("b.cs");
      const patch = [
        "*** Begin Patch",
        "*** Update File: b.cs",
        "@@",
        "-x",
        "+z",
        "*** End Patch",
      ].join("\n");
      const res = await executeApplyPatch({ patch, dryRun: false }, tmpDir, {
        readTracker: tracker,
      });
      expect(res.ok).toBe(true);
      const bytes = await fs.readFile(path.join(tmpDir, "b.cs"));
      expect(bytes.equals(Buffer.concat([BOM, Buffer.from("z\r\ny\r\n")]))).toBe(true);
    });

    it("write_file strips a BOM from content and keeps an existing BOM once", async () => {
      await fs.writeFile(path.join(tmpDir, "c.sln"), Buffer.concat([BOM, Buffer.from("old\n")]));
      await read("c.sln");
      const res = await executeWriteFile(
        { path: "c.sln", content: "﻿new\n", createDirs: true },
        tmpDir,
        { readTracker: tracker },
      );
      expect(res.ok).toBe(true);
      const bytes = await fs.readFile(path.join(tmpDir, "c.sln"));
      expect(bytes.equals(Buffer.concat([BOM, Buffer.from("new\n")]))).toBe(true);
    });

    it("read_file does not show the BOM to the model", async () => {
      await fs.writeFile(path.join(tmpDir, "d.txt"), Buffer.concat([BOM, Buffer.from("hi\n")]));
      const res = await executeReadFile({ path: "d.txt" }, tmpDir, { readTracker: tracker });
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.data.content.startsWith("1\thi")).toBe(true);
    });
  });

  describe("apply_patch correctness and safety (P07-T02)", () => {
    const envelope = (...body: string[]) =>
      ["*** Begin Patch", ...body, "*** End Patch"].join("\n");
    const apply = (patch: string) =>
      executeApplyPatch({ patch, dryRun: false }, tmpDir, { readTracker: tracker });

    it("removes a '-- comment' line in a counted unified diff", async () => {
      await fs.writeFile(path.join(tmpDir, "q.sql"), "select 1;\n-- comment\nselect 2;\n");
      await read("q.sql");
      const patch = [
        "--- a/q.sql\t2024-01-01 00:00:00",
        "+++ b/q.sql\t2024-01-01 00:00:01",
        "@@ -1,3 +1,2 @@",
        " select 1;",
        "--- comment",
        " select 2;",
        "\\ No newline at end of file",
      ].join("\n");
      const res = await apply(patch);
      expect(res.ok).toBe(true);
      expect(await fs.readFile(path.join(tmpDir, "q.sql"), "utf8")).toBe("select 1;\nselect 2;\n");
    });

    it("rejects an ambiguous hunk with PATCH_AMBIGUOUS and line numbers", async () => {
      await fs.writeFile(path.join(tmpDir, "x.ts"), "function a() {\n}\nfunction b() {\n}\n");
      await read("x.ts");
      const res = await apply(envelope("*** Update File: x.ts", "@@", "-}", "+} // end"));
      expect(res.ok).toBe(false);
      expect(res.code).toBe("PATCH_AMBIGUOUS");
      expect(res.error).toContain("lines 2, 4");
    });

    it("uses the @@ line hint to pick the nearest of several matches", async () => {
      await fs.writeFile(path.join(tmpDir, "x.ts"), "function a() {\n}\nfunction b() {\n}\n");
      await read("x.ts");
      const res = await apply(
        ["--- a/x.ts", "+++ b/x.ts", "@@ -4,1 +4,1 @@", "-}", "+} // b"].join("\n"),
      );
      expect(res.ok).toBe(true);
      expect(await fs.readFile(path.join(tmpDir, "x.ts"), "utf8")).toBe(
        "function a() {\n}\nfunction b() {\n} // b\n",
      );
    });

    it("rejects a move whose source is outside the workspace", async () => {
      const outside = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-fsq-out-"));
      try {
        await fs.writeFile(path.join(outside, "victim.txt"), "keep\n");
        const rel = path.relative(tmpDir, path.join(outside, "victim.txt")).replace(/\\/g, "/");
        const res = await executeApplyPatch(
          {
            patch: envelope(`*** Update File: ${rel}`, "*** Move to: stolen.txt", "@@", " keep"),
            dryRun: false,
          },
          tmpDir,
          { readTracker: tracker, bypassReadCheck: true },
        );
        expect(res.ok).toBe(false);
        expect(res.code).toBe("PATH_OUTSIDE_WORKSPACE");
        expect(await fs.readFile(path.join(outside, "victim.txt"), "utf8")).toBe("keep\n");
      } finally {
        await fs.rm(outside, { recursive: true, force: true });
      }
    });

    it("rejects a move whose source is a protected path", async () => {
      await fs.mkdir(path.join(tmpDir, ".git"));
      await fs.writeFile(path.join(tmpDir, ".git", "config"), "[core]\n");
      const res = await executeApplyPatch(
        {
          patch: envelope("*** Update File: .git/config", "*** Move to: cfg.txt", "@@", " [core]"),
          dryRun: false,
        },
        tmpDir,
        { readTracker: tracker, bypassReadCheck: true },
      );
      expect(res.ok).toBe(false);
      expect(res.code).toBe("PROTECTED_PATH");
    });

    it("refuses to Add over an existing file that was not read", async () => {
      await fs.writeFile(path.join(tmpDir, "exists.txt"), "precious\n");
      const res = await apply(envelope("*** Add File: exists.txt", "+clobbered"));
      expect(res.ok).toBe(false);
      expect(res.code).toBe("FILE_EXISTS");
      expect(await fs.readFile(path.join(tmpDir, "exists.txt"), "utf8")).toBe("precious\n");
    });

    it("chains two sections for the same file", async () => {
      await fs.writeFile(path.join(tmpDir, "two.txt"), "one\ntwo\nthree\n");
      await read("two.txt");
      const res = await apply(
        envelope(
          "*** Update File: two.txt",
          "@@",
          "-one",
          "+ONE",
          "*** Update File: two.txt",
          "@@",
          "-three",
          "+THREE",
        ),
      );
      expect(res.ok).toBe(true);
      expect(await fs.readFile(path.join(tmpDir, "two.txt"), "utf8")).toBe("ONE\ntwo\nTHREE\n");
    });

    it("a write failure in the second file leaves the first file unchanged", async () => {
      await fs.writeFile(path.join(tmpDir, "first.txt"), "original\n");
      await fs.writeFile(path.join(tmpDir, "blocker"), "a file, not a directory\n");
      await read("first.txt");
      const res = await apply(
        envelope(
          "*** Update File: first.txt",
          "@@",
          "-original",
          "+changed",
          "*** Add File: blocker/inner.txt",
          "+x",
        ),
      );
      expect(res.ok).toBe(false);
      expect(await fs.readFile(path.join(tmpDir, "first.txt"), "utf8")).toBe("original\n");
      const leftovers = (await fs.readdir(tmpDir)).filter((f) => f.endsWith(".tmp"));
      expect(leftovers).toEqual([]);
    });

    it("PATCH_CONFLICT names the expected line and the closest candidate", async () => {
      const body = Array.from({ length: 10 }, (_, i) => `line ${i}`);
      body[6] = "foo(baz)";
      await fs.writeFile(path.join(tmpDir, "c.ts"), `${body.join("\n")}\n`);
      await read("c.ts");
      const res = await apply(
        ["--- a/c.ts", "+++ b/c.ts", "@@ -3,1 +3,1 @@", "-foo(bar)", "+foo(qux)"].join("\n"),
      );
      expect(res.ok).toBe(false);
      expect(res.code).toBe("PATCH_CONFLICT");
      expect(res.error).toContain('expected "foo(bar)" near line 3');
      expect(res.error).toContain('closest match at line 7: "foo(baz)"');
    });

    it("whitespace-insensitive fallback keeps blank lines and file indentation", async () => {
      await fs.writeFile(path.join(tmpDir, "w.py"), "def f():\n    a = 1\n\n    return a\n");
      await read("w.py");
      const res = await apply(
        envelope(
          "*** Update File: w.py",
          "@@",
          " def f():",
          "-  a = 1",
          "+  a = 2",
          "",
          "   return a",
        ),
      );
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.data.files[0]?.note).toContain("whitespace-insensitive");
      expect(await fs.readFile(path.join(tmpDir, "w.py"), "utf8")).toBe(
        "def f():\n  a = 2\n\n    return a\n",
      );
    });

    it("a pure insertion without a line hint is rejected", async () => {
      await fs.writeFile(path.join(tmpDir, "i.txt"), "a\n");
      await read("i.txt");
      const res = await apply(envelope("*** Update File: i.txt", "@@", "+b"));
      expect(res.ok).toBe(false);
      expect(res.code).toBe("INVALID_PATCH");
    });

    it("unified-diff Add writes the added lines", async () => {
      const res = await apply(
        ["--- /dev/null", "+++ b/new.txt", "@@ -0,0 +1,2 @@", "+hello", "+world"].join("\n"),
      );
      expect(res.ok).toBe(true);
      expect(await fs.readFile(path.join(tmpDir, "new.txt"), "utf8")).toBe("hello\nworld\n");
    });
  });

  describe("edit_file recovery (P07-T03)", () => {
    const edit = (rel: string, old: string, next: string) =>
      executeEditFile({ path: rel, edits: [{ old, new: next, replaceAll: false }] }, tmpDir, {
        readTracker: tracker,
      });

    it("a one-line change in a 2000-line file yields a small diff", async () => {
      const lines = Array.from({ length: 2000 }, (_, i) => `line ${i + 1}`);
      await fs.writeFile(path.join(tmpDir, "big.txt"), `${lines.join("\n")}\n`);
      await read("big.txt");
      const res = await edit("big.txt", "line 1000\n", "line one thousand\n");
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const diffLines = res.data.diff.split("\n");
      expect(diffLines.length).toBeLessThan(20);
      expect(diffLines).toContain("@@ -997,7 +997,7 @@");
      expect(diffLines).toContain("-line 1000");
      expect(diffLines).toContain("+line one thousand");
    });

    it("caps very large diffs with a 'more lines' marker", async () => {
      const lines = Array.from({ length: 600 }, (_, i) => `l${i}`);
      await fs.writeFile(path.join(tmpDir, "all.txt"), lines.join("\n"));
      await read("all.txt");
      const res = await executeWriteFile(
        { path: "all.txt", content: lines.map((l) => `${l}!`).join("\n"), createDirs: true },
        tmpDir,
        { readTracker: tracker },
      );
      expect(res.ok).toBe(true);
      const { generateUnifiedDiff } = await import("../src/index.js");
      const diff = generateUnifiedDiff(
        "all.txt",
        lines.join("\n"),
        lines.map((l) => `${l}!`).join("\n"),
      );
      expect(diff.split("\n").length).toBeLessThan(210);
      expect(diff).toMatch(/… \d+ more lines$/);
    });

    it("hints when old contains read_file line-number prefixes", async () => {
      await fs.writeFile(path.join(tmpDir, "p.ts"), "foo\nbar\n");
      await read("p.ts");
      const res = await edit("p.ts", "12\tfoo", "baz");
      expect(res.ok).toBe(false);
      expect(res.code).toBe("EDIT_NO_MATCH");
      expect(res.error).toContain("line-number prefixes");
    });

    it("shows the closest candidate lines on a real mismatch", async () => {
      await fs.writeFile(path.join(tmpDir, "c.ts"), "a\nb\nconst total = sum(xs);\nc\n");
      await read("c.ts");
      const res = await edit("c.ts", "const total = add(xs);", "x");
      expect(res.ok).toBe(false);
      expect(res.error).toContain("3\tconst total = sum(xs);");
    });

    it("applies a unique curly-quote mismatch", async () => {
      await fs.writeFile(path.join(tmpDir, "q.ts"), "const s = “hi”;\n");
      await read("q.ts");
      const res = await edit("q.ts", 'const s = "hi";', 'const s = "yo";');
      expect(res.ok).toBe(true);
      expect(await fs.readFile(path.join(tmpDir, "q.ts"), "utf8")).toBe('const s = "yo";\n');
    });

    it("does not swap ASCII quote styles (that is a different string literal)", async () => {
      await fs.writeFile(path.join(tmpDir, "q2.ts"), "import x from 'x';\n");
      await read("q2.ts");
      const res = await edit("q2.ts", 'import x from "x";', 'import y from "y";');
      expect(res.ok).toBe(false);
    });

    it("ambiguity lists every matching line and suggests replaceAll", async () => {
      await fs.writeFile(path.join(tmpDir, "d.ts"), "x\ny\nx\n");
      await read("d.ts");
      const res = await edit("d.ts", "x", "z");
      expect(res.code).toBe("EDIT_AMBIGUOUS");
      expect(res.error).toContain("lines 1, 3");
      expect(res.error).toContain("replaceAll");
    });

    it.skipIf(process.platform === "win32")("keeps the executable bit", async () => {
      const file = path.join(tmpDir, "run.sh");
      await fs.writeFile(file, "echo hi\n");
      await fs.chmod(file, 0o755);
      await read("run.sh");
      const res = await edit("run.sh", "echo hi", "echo bye");
      expect(res.ok).toBe(true);
      expect((await fs.stat(file)).mode & 0o777).toBe(0o755);
    });

    it.skipIf(process.platform !== "win32")("read tracker is case-insensitive on Windows", () => {
      const t = new ReadTracker();
      t.record("Src/A.ts", "sha", 1);
      expect(t.get("src/a.ts")?.sha256).toBe("sha");
    });

    it.skipIf(process.platform === "win32")(
      "atomicWriteFile writes through a symlink",
      async () => {
        const { atomicWriteFile } = await import("../src/index.js");
        await fs.writeFile(path.join(tmpDir, "real.txt"), "old\n");
        await fs.symlink("real.txt", path.join(tmpDir, "link.txt"));
        await atomicWriteFile(path.join(tmpDir, "link.txt"), "new\n");
        expect((await fs.lstat(path.join(tmpDir, "link.txt"))).isSymbolicLink()).toBe(true);
        expect(await fs.readFile(path.join(tmpDir, "real.txt"), "utf8")).toBe("new\n");
      },
    );
  });

  describe("read_file secrets and large files (P07-T04)", () => {
    it("blocks .env with SECRET_PATH", async () => {
      await fs.writeFile(path.join(tmpDir, ".env"), "API_KEY=supersecretvalue\n");
      const res = await executeReadFile({ path: ".env" }, tmpDir, { readTracker: tracker });
      expect(res.ok).toBe(false);
      expect(res.code).toBe("SECRET_PATH");
      expect(res.error).toContain("Ask the user");
    });

    it("read_many reports the block per file", async () => {
      await fs.writeFile(path.join(tmpDir, "id_rsa"), "PRIVATE\n");
      const { executeReadMany } = await import("../src/index.js");
      const res = await executeReadMany(
        { items: [{ path: "id_rsa" }], maxTotalLines: 100 },
        tmpDir,
      );
      expect(res.ok).toBe(true);
      if (res.ok) expect(JSON.stringify(res.data.files[0])).toContain("SECRET_PATH");
    });

    it("allowSecretRead globs unlock a specific secret file, still redacted", async () => {
      const key = `sk-ant-${"a".repeat(30)}`;
      await fs.writeFile(path.join(tmpDir, ".env.local"), `ANTHROPIC_API_KEY=${key}\nPORT=3000\n`);
      const res = await executeReadFile({ path: ".env.local" }, tmpDir, {
        readTracker: tracker,
        allowSecretRead: [".env.local"],
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.data.content).toContain("PORT=3000");
      expect(res.data.content).not.toContain(key);
    });

    it("streams files over 10 MB and returns only the requested window", async () => {
      const line = `${"x".repeat(99)}\n`;
      const count = Math.ceil((10 * 1024 * 1024) / line.length) + 100;
      await fs.writeFile(path.join(tmpDir, "huge.log"), line.repeat(count));
      const res = await executeReadFile({ path: "huge.log", offset: 5, limit: 3 }, tmpDir, {
        readTracker: tracker,
      });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.data.startLine).toBe(5);
      expect(res.data.endLine).toBe(7);
      expect(res.data.content.split("\n")[0]).toMatch(/^5\tx+$/);
      expect(res.data.content).toContain("large file");
      expect(tracker.get("huge.log")?.sha256).toBe(res.data.sha256);
    });

    it("writes to secret paths escalate to R3", async () => {
      const { applyPatchContract, editFileContract, writeFileContract } = await import(
        "../src/index.js"
      );
      expect(writeFileContract.riskOf?.({ path: ".env", content: "", createDirs: true })).toBe(
        "R3",
      );
      expect(writeFileContract.riskOf?.({ path: "a.ts", content: "", createDirs: true })).toBe(
        "R1",
      );
      expect(
        editFileContract.riskOf?.({
          path: "keys/server.pem",
          edits: [{ old: "a", new: "b", replaceAll: false }],
        }),
      ).toBe("R3");
      expect(
        applyPatchContract.riskOf?.({
          patch: "*** Begin Patch\n*** Add File: .env\n+X=1\n*** End Patch",
          dryRun: false,
        }),
      ).toBe("R3");
    });
  });

  describe("tool descriptions tell the model how to recover (P07)", () => {
    it("describe formats, prerequisites and limits", async () => {
      const t = await import("../src/index.js");
      expect(t.applyPatchContract.description).toContain("*** Begin Patch");
      expect(t.applyPatchContract.description).toContain("*** Update File: src/app.ts");
      expect(t.editFileContract.description).toContain("line-number prefixes");
      expect(t.readFileContract.description).toContain("Secret files");
      expect(t.writeFileContract.description).toContain("read_file first");
      expect(t.globContract.description).toContain("workspace-relative");
      expect(t.listDirContract.description).toContain(".gitignore");
    });
  });
});

describe("generateUnifiedDiff line counting (UX phantom row)", async () => {
  const { generateUnifiedDiff } = await import("../src/index.js");
  it("does not count the trailing newline as an extra blank line", () => {
    const before = "a\nb\nc\nd\n";
    const after = "a\nB\nc\nd\n";
    const diff = generateUnifiedDiff("f.ts", before, after);
    expect(diff).toContain("@@ -1,4 +1,4 @@");
    const body = diff.split("\n").slice(3);
    expect(body).toEqual([" a", "-b", "+B", " c", " d"]);
  });

  it("shows a newline-only change at the end of the file", () => {
    const diff = generateUnifiedDiff("f.ts", "a\nb", "a\nb\n");
    expect(diff).toContain("-b");
    expect(diff).toContain("\\ No newline at end of file");
    expect(diff).toContain("+b");
  });

  it("handles empty files on either side", () => {
    expect(generateUnifiedDiff("f.ts", "", "x\n")).toContain("@@ -0,0 +1,1 @@");
    expect(generateUnifiedDiff("f.ts", "x\n", "")).toContain("@@ -1,1 +0,0 @@");
  });
});
