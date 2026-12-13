import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeEditFile, previewChange, previewWriteDiff, ReadTracker } from "../src/index.js";

describe("diff previews before approval (P12-T04)", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "rylow-preview-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("edit_file dryRun returns the diff and writes nothing, even without a prior read", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "one\ntwo\nthree\n");
    const tracker = new ReadTracker();
    const res = await executeEditFile(
      { path: "a.ts", edits: [{ old: "two", new: "2", replaceAll: false }] },
      dir,
      { dryRun: true, readTracker: tracker },
    );
    expect(res.ok).toBe(true);
    expect(res.data?.diff).toContain("-two");
    expect(res.data?.diff).toContain("+2");
    expect(await fs.readFile(path.join(dir, "a.ts"), "utf8")).toBe("one\ntwo\nthree\n");
    expect(tracker.get("a.ts")).toBeUndefined();
  });

  it("previewChange mirrors what edit_file would do and is silent about failures", async () => {
    await fs.writeFile(path.join(dir, "a.ts"), "alpha\nbeta\n");
    const diff = await previewChange(
      "edit_file",
      { path: "a.ts", edits: [{ old: "beta", new: "gamma" }] },
      dir,
    );
    expect(diff).toContain("-beta");
    expect(diff).toContain("+gamma");
    // The pattern does not match: no preview (the real call reports the error).
    expect(
      await previewChange("edit_file", { path: "a.ts", edits: [{ old: "zzz", new: "y" }] }, dir),
    ).toBeUndefined();
    // Bad input and unknown tools give nothing instead of throwing.
    expect(await previewChange("edit_file", { path: 3 }, dir)).toBeUndefined();
    expect(await previewChange("grep", { pattern: "x" }, dir)).toBeUndefined();
  });

  it("write_file previews a diff against the file on disk, and an all-added diff for a new file", async () => {
    await fs.writeFile(path.join(dir, "w.txt"), "old\nkeep\n");
    expect(previewWriteDiff({ path: "w.txt", content: "new\nkeep\n" }, dir)).toMatch(
      /-old[\s\S]*\+new/,
    );
    const created = previewWriteDiff({ path: "fresh.txt", content: "a\nb\n" }, dir);
    expect(created).toContain("+a");
    expect(created).not.toContain("\n-");
    expect(previewWriteDiff({ path: "w.txt", content: "old\nkeep\n" }, dir)).toBeUndefined();
  });

  it("apply_patch previews the patch text", async () => {
    const patch = "*** Begin Patch\n*** Add File: x.ts\n+hi\n*** End Patch";
    expect(await previewChange("apply_patch", { patch }, dir)).toBe(patch);
    expect(await previewChange("apply_patch", { patch: "  " }, dir)).toBeUndefined();
  });

  it("never previews secret files, paths outside the workspace, or protected paths", async () => {
    await fs.writeFile(path.join(dir, ".env"), "TOKEN=abc\n");
    expect(
      await previewChange("edit_file", { path: ".env", edits: [{ old: "abc", new: "x" }] }, dir),
    ).toBeUndefined();
    expect(previewWriteDiff({ path: ".env", content: "TOKEN=zzz\n" }, dir)).toBeUndefined();
    expect(previewWriteDiff({ path: "../outside.txt", content: "x" }, dir)).toBeUndefined();
    expect(previewWriteDiff({ path: "id_rsa", content: "x" }, dir)).toBeUndefined();
  });
});
