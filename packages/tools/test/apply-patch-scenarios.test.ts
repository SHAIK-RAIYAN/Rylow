import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeApplyPatch } from "../src/fs/apply-patch.js";
import { executeReadFile } from "../src/fs/read-file.js";
import { ReadTracker } from "../src/fs/read-tracker.js";

/**
 * Scenario corpus for apply_patch. Each scenario starts from `files`, applies `patch` after
 * reading every starting file, then checks the resulting files (`null` = must not exist) or
 * the error code. Original fixtures covering: context lines, fuzzy tiers, end-of-file anchors,
 * add / delete / move, CRLF, unicode, atomicity and malformed input.
 */
interface Scenario {
  name: string;
  files: Record<string, string>;
  patch: string;
  expectFiles?: Record<string, string | null>;
  expectError?: string;
}

const env = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");

const scenarios: Scenario[] = [
  {
    name: "add a file",
    files: {},
    patch: env("*** Add File: notes/new.txt", "+hello", "+world"),
    expectFiles: { "notes/new.txt": "hello\nworld\n" },
  },
  {
    name: "update with surrounding context lines",
    files: { "a.ts": "one\ntwo\nthree\nfour\n" },
    patch: env("*** Update File: a.ts", "@@", " one", "-two", "+TWO", " three", "*** End of File"),
    expectFiles: { "a.ts": "one\nTWO\nthree\nfour\n" },
  },
  {
    name: "several hunks apply in order",
    files: { "a.ts": "a\nb\nc\nd\ne\nf\ng\n" },
    patch: env("*** Update File: a.ts", "@@", "-b", "+B", "@@", "-f", "+F"),
    expectFiles: { "a.ts": "a\nB\nc\nd\ne\nF\ng\n" },
  },
  {
    name: "a context header picks the right one of two identical blocks",
    files: { "svc.ts": "function a() {\n  return 1;\n}\nfunction b() {\n  return 1;\n}\n" },
    patch: env("*** Update File: svc.ts", "@@ function b() {", "-  return 1;", "+  return 2;"),
    expectFiles: { "svc.ts": "function a() {\n  return 1;\n}\nfunction b() {\n  return 2;\n}\n" },
  },
  {
    name: "identical blocks without a context header are ambiguous",
    files: { "svc.ts": "x\ny\nx\ny\n" },
    patch: env("*** Update File: svc.ts", "@@", "-x", "+z"),
    expectError: "PATCH_AMBIGUOUS",
  },
  {
    name: "an end-of-file marker anchors the hunk at the last match",
    files: { "log.txt": "tail\nmiddle\ntail\n" },
    patch: env("*** Update File: log.txt", "@@", "-tail", "+END", "*** End of File"),
    expectFiles: { "log.txt": "tail\nmiddle\nEND\n" },
  },
  {
    name: "trailing whitespace in the file does not block a match",
    files: { "w.txt": "keep  \nchange me \t\nkeep2\n" },
    patch: env("*** Update File: w.txt", "@@", "-change me", "+changed"),
    expectFiles: { "w.txt": "keep  \nchanged\nkeep2\n" },
  },
  {
    name: "indentation drift matches and the new lines follow the file's indentation",
    files: { "p.py": "def f():\n        x = 1\n        return x\n" },
    patch: env("*** Update File: p.py", "@@", "-x = 1", "+x = 2", "+y = 3"),
    expectFiles: { "p.py": "def f():\n        x = 2\n        y = 3\n        return x\n" },
  },
  {
    name: "curly quotes and an em dash in the file match plain ones in the patch",
    files: { "t.md": "He said “hi” — twice\nend\n" },
    patch: env("*** Update File: t.md", "@@", '-He said "hi" - twice', "+He said bye"),
    expectFiles: { "t.md": "He said bye\nend\n" },
  },
  {
    name: "move a file and edit it",
    files: { "old/name.ts": "export const v = 1;\n" },
    patch: env(
      "*** Update File: old/name.ts",
      "*** Move to: new/name.ts",
      "@@",
      "-export const v = 1;",
      "+export const v = 2;",
    ),
    expectFiles: { "old/name.ts": null, "new/name.ts": "export const v = 2;\n" },
  },
  {
    name: "delete a file",
    files: { "gone.txt": "bye\n", "stay.txt": "hi\n" },
    patch: env("*** Delete File: gone.txt"),
    expectFiles: { "gone.txt": null, "stay.txt": "hi\n" },
  },
  {
    name: "CRLF files keep CRLF, including the added line",
    files: { "win.txt": "a\r\nb\r\nc\r\n" },
    patch: env("*** Update File: win.txt", "@@", "-b", "+b1", "+b2"),
    expectFiles: { "win.txt": "a\r\nb1\r\nb2\r\nc\r\n" },
  },
  {
    name: "CJK text and emoji survive",
    files: { "i18n.txt": "こんにちは\n\u{1F600} smile\n" },
    patch: env("*** Update File: i18n.txt", "@@", "-\u{1F600} smile", "+\u{1F600} grin"),
    expectFiles: { "i18n.txt": "こんにちは\n\u{1F600} grin\n" },
  },
  {
    name: "an update with no hunks is rejected",
    files: { "a.txt": "x\n" },
    patch: env("*** Update File: a.txt"),
    expectError: "INVALID_PATCH",
  },
  {
    name: "one failing hunk leaves every file untouched",
    files: { "a.txt": "a\n", "b.txt": "b\n" },
    patch: env(
      "*** Update File: a.txt",
      "@@",
      "-a",
      "+A",
      "*** Update File: b.txt",
      "@@",
      "-nope",
      "+x",
    ),
    expectError: "PATCH_CONFLICT",
    expectFiles: { "a.txt": "a\n", "b.txt": "b\n" },
  },
  {
    name: "a heredoc wrapper is accepted",
    files: { "h.txt": "1\n" },
    patch: ["apply_patch <<'EOF'", env("*** Update File: h.txt", "@@", "-1", "+2"), "EOF"].join(
      "\n",
    ),
    expectFiles: { "h.txt": "2\n" },
  },
  {
    name: "unified diff: update",
    files: { "u.txt": "a\nb\nc\n" },
    patch: ["--- a/u.txt", "+++ b/u.txt", "@@ -1,3 +1,3 @@", " a", "-b", "+B", " c"].join("\n"),
    expectFiles: { "u.txt": "a\nB\nc\n" },
  },
  {
    name: "unified diff: new file and delete",
    files: { "d.txt": "x\n" },
    patch: [
      "--- /dev/null",
      "+++ b/fresh.txt",
      "@@ -0,0 +1,2 @@",
      "+l1",
      "+l2",
      "--- a/d.txt",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-x",
    ].join("\n"),
    expectFiles: { "fresh.txt": "l1\nl2\n", "d.txt": null },
  },
  {
    name: "a miscounted unified header is an error, not half an edit",
    files: { "m.txt": "1\n2\n3\n4\n" },
    patch: [
      "--- a/m.txt",
      "+++ b/m.txt",
      "@@ -1,2 +1,2 @@",
      " 1",
      "-2",
      "+two",
      " 3",
      "-4",
      "+four",
    ].join("\n"),
    expectError: "INVALID_PATCH",
    expectFiles: { "m.txt": "1\n2\n3\n4\n" },
  },
  {
    name: "a patch outside the workspace is refused",
    files: {},
    patch: env("*** Add File: ../escape.txt", "+x"),
    expectError: "PATH_OUTSIDE_WORKSPACE",
  },
];

let root: string;
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "rylow-patchsc-")));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(path.join(path.dirname(root), "escape.txt"), { force: true });
});

describe("apply_patch scenario corpus", () => {
  for (const sc of scenarios) {
    it(sc.name, async () => {
      const tracker = new ReadTracker();
      for (const [rel, content] of Object.entries(sc.files)) {
        const abs = path.join(root, rel);
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, content);
        await executeReadFile({ path: rel }, root, { readTracker: tracker });
      }
      const res = await executeApplyPatch({ patch: sc.patch }, root, { readTracker: tracker });
      if (sc.expectError) {
        expect(res.ok, JSON.stringify(res)).toBe(false);
        expect(res.code).toBe(sc.expectError);
      } else {
        expect(res.ok, JSON.stringify(res)).toBe(true);
      }
      for (const [rel, want] of Object.entries(sc.expectFiles ?? {})) {
        const abs = path.join(root, rel);
        if (want === null) await expect(fs.access(abs)).rejects.toThrow();
        else expect(await fs.readFile(abs, "utf8"), rel).toBe(want);
      }
    });
  }
});
