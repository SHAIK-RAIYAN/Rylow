import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeApplyPatch } from "../src/fs/apply-patch.js";
import { restoreRegionEols } from "../src/fs/diff-util.js";
import { executeEditFile } from "../src/fs/edit-file.js";
import { executeReadFile } from "../src/fs/read-file.js";
import { ReadTracker } from "../src/fs/read-tracker.js";
import { executeWriteFile } from "../src/fs/write-file.js";

let root: string;
let tracker: ReadTracker;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "rylow-edit-hard-")));
  tracker = new ReadTracker();
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const p = (rel: string) => path.join(root, rel);
const read = (rel: string) => executeReadFile({ path: rel }, root, { readTracker: tracker });
const AWS = "AKIAIOSFODNN7EXAMPLE";

describe("redaction round trip (TOOLS-READ-03, TOOLS-EDIT-01)", () => {
  it("write_file refuses to write back a [REDACTED:...] placeholder", async () => {
    await fs.writeFile(p("config.ts"), `export const key = "${AWS}";\n`);
    const r = await read("config.ts");
    expect(JSON.stringify(r)).toContain("[REDACTED:");
    const res = await executeWriteFile(
      {
        path: "config.ts",
        content: 'export const key = "[REDACTED:AWS_ACCESS_KEY]";\n',
        createDirs: true,
      },
      root,
      { readTracker: tracker },
    );
    expect(res.ok).toBe(false);
    expect(res.code).toBe("REDACTED_PLACEHOLDER");
    expect(await fs.readFile(p("config.ts"), "utf8")).toContain(AWS);
  });

  it("edit_file refuses to introduce a placeholder but edits other lines", async () => {
    await fs.writeFile(p("c.ts"), `const a = 1;\nconst key = "${AWS}";\n`);
    await read("c.ts");
    const bad = await executeEditFile(
      {
        path: "c.ts",
        edits: [{ old: "const a = 1;", new: "const a = '[REDACTED:X]';", replaceAll: false }],
      },
      root,
      { readTracker: tracker },
    );
    expect(bad.ok).toBe(false);
    expect(bad.code).toBe("REDACTED_PLACEHOLDER");
    const good = await executeEditFile(
      { path: "c.ts", edits: [{ old: "const a = 1;", new: "const a = 2;", replaceAll: false }] },
      root,
      { readTracker: tracker },
    );
    expect(good.ok).toBe(true);
    expect(await fs.readFile(p("c.ts"), "utf8")).toContain(AWS);
  });

  it("edit_file diff and no-match hint do not leak secrets", async () => {
    await fs.writeFile(p("d.ts"), `const key = "${AWS}";\nconst n = 1;\n`);
    await read("d.ts");
    const ok = await executeEditFile(
      { path: "d.ts", edits: [{ old: "const n = 1;", new: "const n = 2;", replaceAll: false }] },
      root,
      { readTracker: tracker },
    );
    expect(ok.ok).toBe(true);
    expect(ok.data?.diff).not.toContain(AWS);
    await read("d.ts");
    const miss = await executeEditFile(
      { path: "d.ts", edits: [{ old: "const keyy = 1;", new: "x", replaceAll: false }] },
      root,
      { readTracker: tracker },
    );
    expect(miss.ok).toBe(false);
    expect(miss.error).not.toContain(AWS);
  });

  it("apply_patch refuses a placeholder and redacts its diff", async () => {
    await fs.writeFile(p("e.ts"), `const key = "${AWS}";\nconst n = 1;\n`);
    await read("e.ts");
    const patch = [
      "*** Begin Patch",
      "*** Update File: e.ts",
      "@@",
      "-const n = 1;",
      "+const n = '[REDACTED:X]';",
      "*** End Patch",
    ].join("\n");
    const res = await executeApplyPatch({ patch }, root, { readTracker: tracker });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("REDACTED_PLACEHOLDER");
  });
});

describe("encoding and line endings", () => {
  it("edit_file refuses a UTF-16 file instead of corrupting it (G11)", async () => {
    const buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("a = 1\n", "utf16le")]);
    await fs.writeFile(p("u16.txt"), buf);
    tracker.record("u16.txt", "x", 0);
    const res = await executeEditFile(
      { path: "u16.txt", edits: [{ old: "a", new: "b", replaceAll: false }] },
      root,
      { readTracker: tracker, bypassReadCheck: true },
    );
    expect(res.ok).toBe(false);
    expect(res.code).toBe("ENCODING_UNSUPPORTED");
    expect((await fs.readFile(p("u16.txt"))).equals(buf)).toBe(true);
  });

  it("edit_file refuses invalid UTF-8 (Latin-1)", async () => {
    const buf = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    await fs.writeFile(p("l1.txt"), buf);
    const res = await executeEditFile(
      { path: "l1.txt", edits: [{ old: "caf", new: "tea", replaceAll: false }] },
      root,
      { readTracker: tracker, bypassReadCheck: true },
    );
    expect(res.code).toBe("ENCODING_UNSUPPORTED");
    expect((await fs.readFile(p("l1.txt"))).equals(buf)).toBe(true);
  });

  it("edit_file keeps each untouched line's own ending in a mixed file (TOOLS-EDIT-02)", async () => {
    await fs.writeFile(p("m.txt"), "a\r\nb\nc\r\nd\n");
    await read("m.txt");
    const res = await executeEditFile(
      { path: "m.txt", edits: [{ old: "c", new: "C", replaceAll: false }] },
      root,
      { readTracker: tracker },
    );
    expect(res.ok).toBe(true);
    expect(await fs.readFile(p("m.txt"), "utf8")).toBe("a\r\nb\nC\r\nd\n");
  });

  it("apply_patch keeps untouched line endings too", async () => {
    await fs.writeFile(p("m2.txt"), "a\r\nb\nc\r\nd\n");
    await read("m2.txt");
    const patch = [
      "*** Begin Patch",
      "*** Update File: m2.txt",
      "@@",
      "-c",
      "+C",
      "*** End Patch",
    ].join("\n");
    const res = await executeApplyPatch({ patch }, root, { readTracker: tracker });
    expect(res.ok).toBe(true);
    expect(await fs.readFile(p("m2.txt"), "utf8")).toBe("a\r\nb\nC\r\nd\n");
  });

  it("restoreRegionEols handles inserts, deletes and a missing final newline", () => {
    expect(restoreRegionEols("a\r\nb\r\n", "a\nx\nb\n", "\r\n")).toBe("a\r\nx\r\nb\r\n");
    expect(restoreRegionEols("a\nb\n", "a\n", "\n")).toBe("a\n");
    expect(restoreRegionEols("a\r\nb", "a\r\nB".replace("\r", ""), "\r\n")).toBe("a\r\nB");
  });

  it("write_file keeps CRLF the model wrote in a new file and defaults .bat to CRLF (TOOLS-WRITE-02)", async () => {
    const a = await executeWriteFile(
      { path: "n.txt", content: "a\r\nb\r\n", createDirs: true },
      root,
      {
        readTracker: tracker,
      },
    );
    expect(a.ok).toBe(true);
    expect(await fs.readFile(p("n.txt"), "utf8")).toBe("a\r\nb\r\n");
    const b = await executeWriteFile(
      { path: "x.bat", content: "@echo off\necho hi\n", createDirs: true },
      root,
      {
        readTracker: tracker,
      },
    );
    expect(b.ok).toBe(true);
    expect(await fs.readFile(p("x.bat"), "utf8")).toBe("@echo off\r\necho hi\r\n");
  });

  it("write_file honours createDirs:false (TOOLS-WRITE-01)", async () => {
    const res = await executeWriteFile(
      { path: "typo/dir/f.txt", content: "x", createDirs: false },
      root,
      {
        readTracker: tracker,
      },
    );
    expect(res.ok).toBe(false);
    expect(res.code).toBe("NOT_FOUND");
    await expect(fs.access(p("typo"))).rejects.toThrow();
  });
});
